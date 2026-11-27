// Web Audio and <audio> over the platform's mixer (platform/porth_audio.c). Nodes here mirror the mixer's by id:
// gain, stereo panner, buffer source, oscillator and media element source are real, the rest pass sound through.
import {
  audioOpen, audioRate, audioTime, audioSuspend, audioDecode, audioBufferCreate, audioBufferInfo, audioBufferRead, audioBufferWrite,
  audioNode, audioConnect, audioDisconnect, audioParam, audioParamValue, audioSourceBuffer, audioSourceLoop, audioSourceStart,
  audioSourceStop, audioOscillatorType, audioMediaOpen, audioMediaPlay, audioMediaSeek, audioMediaTime, audioMediaLoop,
  audioMediaVolume, audioMediaEnded, audioCollect,
} from './native.js';
import { readUrl, isRemote } from './resources.js';
import { httpRequest } from './net.js';
import { DOMEvent, DOMEventTarget, HTMLElement, elementFactories } from './dom.js';

const debug = process.env.PORTH_DEBUG ? text => console.error(`porth: ${text}`) : () => {};

const GAIN = 1, PANNER = 2, SOURCE = 3, OSCILLATOR = 4, MEDIA = 5, DESTINATION = 1;

// nodes the mixer holds, by id: it frees the ones that are done and pollAudio hears which
const live = new Map();
const playing = new Set();
let started = false;

const start = () => {
  if (started) return;
  started = true;
  debug(audioOpen() ? `audio: mixing at ${audioRate()} Hz` : 'audio: no device, the mix is silent');
};

// a DOMException in all but class: pages read its name
const failure = (message, name) => {
  const error = new Error(message);
  error.name = name;
  return error;
};

const loadBytes = async url => {
  if (!isRemote(url)) return readUrl(url);
  const got = await httpRequest(url, 'GET', [], undefined);
  return got.status >= 200 && got.status < 300 ? got.body : null;
};

class AudioParam {
  constructor(node, slot, value, minValue, maxValue) {
    this._node = node;
    this._slot = slot;
    this._value = value;
    this.defaultValue = value;
    this.minValue = minValue;
    this.maxValue = maxValue;
    this.automationRate = 'k-rate';
  }
  get value() {
    const node = this._node;
    return node !== null && node._id !== 0 ? audioParamValue(node._id, this._slot) : this._value;
  }
  set value(value) {
    this._value = +value;
    this._send(0, +value, 0, 0);
  }
  _send(op, value, when, extra) {
    if (this._node !== null) audioParam(this._node._ensure(), this._slot, op, value, when, extra);
    return this;
  }
  setValueAtTime(value, when) { this._value = +value; return this._send(1, +value, +when, 0); }
  linearRampToValueAtTime(value, when) { this._value = +value; return this._send(2, +value, +when, 0); }
  exponentialRampToValueAtTime(value, when) { this._value = +value; return this._send(3, +value, +when, 0); }
  setTargetAtTime(value, when, timeConstant) { this._value = +value; return this._send(4, +value, +when, +timeConstant); }
  setValueCurveAtTime(values, when, duration) {
    const last = values.length - 1;
    for (let i = 0; i <= last; i++) this._send(i === 0 ? 1 : 2, +values[i], when + duration * (last === 0 ? 0 : i / last), 0);
    return this;
  }
  cancelScheduledValues(when) { return this._send(5, 0, +when, 0); }
  cancelAndHoldAtTime(when) {
    const held = this.value;
    this._send(5, 0, +when, 0);
    return this._send(1, held, +when, 0);
  }
}

class AudioNode extends DOMEventTarget {
  constructor(context, kind) {
    super();
    this.context = context;
    this.numberOfInputs = 1;
    this.numberOfOutputs = 1;
    this.channelCount = 2;
    this.channelCountMode = 'max';
    this.channelInterpretation = 'speakers';
    this._kind = kind;
    this._outputs = [];
    this._params = [];
    // a source that ended stays gone; other nodes come back when used again
    this._over = false;
    this._id = 0;
    if (kind !== 0) this._create();
  }
  _create() {
    this._id = audioNode(this._kind);
    if (this._id !== 0) live.set(this._id, this);
  }
  // the mixer's id, making its node again if it was freed while idle
  _ensure() {
    if (this._id !== 0 || this._over || this._kind === 0) return this._id;
    this._create();
    for (const param of this._params) audioParam(this._id, param._slot, 0, param._value, 0, 0);
    for (const to of this._outputs) audioConnect(this._id, to._ensure());
    return this._id;
  }
  connect(to) {
    // modulating a param with a signal isn't mixed
    if (!(to instanceof AudioNode)) return undefined;
    if (!this._outputs.includes(to)) this._outputs.push(to);
    audioConnect(this._ensure(), to._ensure());
    return to;
  }
  disconnect(to) {
    if (to instanceof AudioNode) {
      const at = this._outputs.indexOf(to);
      if (at !== -1) this._outputs.splice(at, 1);
      if (this._id !== 0 && to._id !== 0) audioDisconnect(this._id, to._id);
      return;
    }
    this._outputs = [];
    if (this._id !== 0) audioDisconnect(this._id, 0);
  }
  _param(slot, value, minValue, maxValue) {
    const param = new AudioParam(this, slot, value, minValue, maxValue);
    this._params.push(param);
    return param;
  }
}

class AudioDestinationNode extends AudioNode {
  constructor(context) {
    super(context, 0);
    this._id = DESTINATION;
    this.numberOfOutputs = 0;
    this.maxChannelCount = 2;
  }
  _ensure() { return DESTINATION; }
}

class GainNode extends AudioNode {
  constructor(context, options) {
    super(context, GAIN);
    this.gain = this._param(0, 1, -3.4e38, 3.4e38);
    if (options?.gain !== undefined) this.gain.value = options.gain;
  }
}

class StereoPannerNode extends AudioNode {
  constructor(context, options) {
    super(context, PANNER);
    this.pan = this._param(0, 0, -1, 1);
    if (options?.pan !== undefined) this.pan.value = options.pan;
  }
}

class AudioBuffer {
  constructor(options, id) {
    this._id = id ?? audioBufferCreate(options.numberOfChannels ?? 1, options.length, options.sampleRate);
    const info = audioBufferInfo(this._id);
    this.numberOfChannels = info.channels;
    this.length = info.frames;
    this.sampleRate = info.rate;
    this.duration = info.rate > 0 ? info.frames / info.rate : 0;
    // samples the page asked for and may have written to
    this._channels = [];
  }
  getChannelData(channel) {
    let samples = this._channels[channel];
    if (!samples) {
      samples = this._channels[channel] = new Float32Array(this.length);
      audioBufferRead(this._id, channel, samples);
    }
    return samples;
  }
  copyFromChannel(destination, channel, offset = 0) {
    destination.set(this.getChannelData(channel).subarray(offset, offset + destination.length));
  }
  copyToChannel(source, channel, offset = 0) {
    this.getChannelData(channel).set(source, offset);
  }
  // what the page wrote into its channel arrays, before a source plays them
  _sync() {
    for (let channel = 0; channel < this._channels.length; channel++) {
      if (this._channels[channel]) audioBufferWrite(this._id, channel, this._channels[channel]);
    }
  }
}

class AudioScheduledSourceNode extends AudioNode {
  constructor(context, kind) {
    super(context, kind);
    this.numberOfInputs = 0;
    this.onended = null;
    this._started = false;
  }
  stop(when = 0) {
    if (this._id !== 0) audioSourceStop(this._id, when);
  }
}

class AudioBufferSourceNode extends AudioScheduledSourceNode {
  constructor(context, options) {
    super(context, SOURCE);
    this.playbackRate = this._param(0, 1, -3.4e38, 3.4e38);
    this.detune = this._param(1, 0, -3.4e38, 3.4e38);
    this._buffer = null;
    this._loop = false;
    this._loopStart = 0;
    this._loopEnd = 0;
    if (options?.buffer) this.buffer = options.buffer;
    if (options?.loop) this.loop = true;
    if (options?.playbackRate !== undefined) this.playbackRate.value = options.playbackRate;
  }
  get buffer() { return this._buffer; }
  set buffer(buffer) {
    this._buffer = buffer;
    if (buffer) buffer._sync();
    if (this._id !== 0) audioSourceBuffer(this._id, buffer ? buffer._id : 0);
  }
  get loop() { return this._loop; }
  set loop(on) { this._loop = !!on; this._sendLoop(); }
  get loopStart() { return this._loopStart; }
  set loopStart(seconds) { this._loopStart = +seconds; this._sendLoop(); }
  get loopEnd() { return this._loopEnd; }
  set loopEnd(seconds) { this._loopEnd = +seconds; this._sendLoop(); }
  _sendLoop() {
    if (this._id !== 0) audioSourceLoop(this._id, this._loop, this._loopStart, this._loopEnd);
  }
  start(when = 0, offset = 0, duration) {
    if (this._started) throw failure('cannot call start more than once', 'InvalidStateError');
    this._started = true;
    if (this._id !== 0) audioSourceStart(this._id, when, offset, duration === undefined ? -1 : duration);
  }
}

const shapes = [ 'sine', 'square', 'sawtooth', 'triangle' ];

class OscillatorNode extends AudioScheduledSourceNode {
  constructor(context, options) {
    super(context, OSCILLATOR);
    this.frequency = this._param(0, 440, -24000, 24000);
    this.detune = this._param(1, 0, -3.4e38, 3.4e38);
    this._type = 'sine';
    if (options?.type) this.type = options.type;
    if (options?.frequency !== undefined) this.frequency.value = options.frequency;
  }
  get type() { return this._type; }
  set type(shape) {
    if (!shapes.includes(shape)) return;
    this._type = shape;
    if (this._id !== 0) audioOscillatorType(this._id, shapes.indexOf(shape));
  }
  setPeriodicWave() {}
  start(when = 0) {
    if (this._started) throw failure('cannot call start more than once', 'InvalidStateError');
    this._started = true;
    if (this._id !== 0) audioSourceStart(this._id, when, 0, -1);
  }
}

class MediaElementAudioSourceNode extends AudioNode {
  constructor(context, options) {
    super(context, 0);
    this.numberOfInputs = 0;
    this.mediaElement = options.mediaElement;
    this._kind = MEDIA;
    // the element's own mixer node, rerouted: until now it played straight to the speakers
    this._id = this.mediaElement._node;
    audioDisconnect(this._id, 0);
  }
  _ensure() { return this._id; }
}

// a node with no processing behind it yet: sound passes through unchanged
class PassNode extends AudioNode {
  constructor(context, params) {
    super(context, GAIN);
    this._params.push(new AudioParam(this, 0, 1, 1, 1));
    for (const name in params) this[name] = new AudioParam(null, 0, params[name], -3.4e38, 3.4e38);
  }
}

class AnalyserNode extends PassNode {
  constructor(context) {
    super(context, {});
    this.fftSize = 2048;
    this.minDecibels = -100;
    this.maxDecibels = -30;
    this.smoothingTimeConstant = 0.8;
  }
  get frequencyBinCount() { return this.fftSize / 2; }
  getByteFrequencyData(array) { array.fill(0); }
  getFloatFrequencyData(array) { array.fill(this.minDecibels); }
  getByteTimeDomainData(array) { array.fill(128); }
  getFloatTimeDomainData(array) { array.fill(0); }
}

const contexts = new Set();

class AudioContext extends DOMEventTarget {
  constructor(options) {
    super();
    start();
    this.sampleRate = audioRate();
    this.destination = new AudioDestinationNode(this);
    this.listener = { positionX: new AudioParam(null, 0, 0), positionY: new AudioParam(null, 0, 0), positionZ: new AudioParam(null, 0, 0), setPosition() {}, setOrientation() {} };
    this.baseLatency = 512 / this.sampleRate;
    this.outputLatency = this.baseLatency;
    this.onstatechange = null;
    // no autoplay policy to wait out: a native program may make sound from the start
    this.state = 'running';
    this.audioWorklet = { addModule: () => Promise.reject(failure('AudioWorklet is not supported', 'NotSupportedError')) };
    contexts.add(this);
  }
  get currentTime() { return audioTime(); }
  _setState(state) {
    if (this.state === state || this.state === 'closed') return Promise.resolve();
    this.state = state;
    // one mixer plays every context: it stops only when none of them runs
    let running = false;
    for (const context of contexts) running ||= context.state === 'running';
    audioSuspend(!running);
    setTimeout(() => this.dispatchEvent(new DOMEvent('statechange')), 0);
    return Promise.resolve();
  }
  resume() { return this._setState('running'); }
  suspend() { return this._setState('suspended'); }
  close() {
    const done = this._setState('closed');
    contexts.delete(this);
    return done;
  }
  getOutputTimestamp() { return { contextTime: this.currentTime, performanceTime: performance.now() }; }
  createGain() { return new GainNode(this); }
  createStereoPanner() { return new StereoPannerNode(this); }
  createBufferSource() { return new AudioBufferSourceNode(this); }
  createOscillator() { return new OscillatorNode(this); }
  createMediaElementSource(mediaElement) { return new MediaElementAudioSourceNode(this, { mediaElement }); }
  createBuffer(numberOfChannels, length, sampleRate) { return new AudioBuffer({ numberOfChannels, length, sampleRate }); }
  createBiquadFilter() { return new PassNode(this, { frequency: 350, detune: 0, Q: 1, gain: 0 }); }
  createDynamicsCompressor() { return new PassNode(this, { threshold: -24, knee: 30, ratio: 12, attack: 0.003, release: 0.25 }); }
  createDelay() { return new PassNode(this, { delayTime: 0 }); }
  createPanner() { return new PassNode(this, { positionX: 0, positionY: 0, positionZ: 0, orientationX: 1, orientationY: 0, orientationZ: 0 }); }
  createWaveShaper() { return new PassNode(this, {}); }
  createConvolver() { return new PassNode(this, {}); }
  createAnalyser() { return new AnalyserNode(this); }
  createConstantSource() { return new OscillatorNode(this, { frequency: 0 }); }
  createPeriodicWave() { return {}; }
  decodeAudioData(data, onDecoded, onError) {
    return new Promise((resolve, reject) => {
      // after the current task, as a decode that runs elsewhere would land
      setTimeout(() => {
        const began = performance.now(), id = audioDecode(new Uint8Array(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength));
        if (id === 0) {
          const error = failure('unable to decode audio data', 'EncodingError');
          if (onError) onError(error);
          reject(error);
          return;
        }
        const buffer = new AudioBuffer(null, id);
        debug(`audio: decoded ${buffer.duration.toFixed(1)} s in ${(performance.now() - began).toFixed(0)} ms`);
        if (onDecoded) onDecoded(buffer);
        resolve(buffer);
      }, 0);
    });
  }
}

// --- <audio>

const playable = /(ogg|vorbis|mpeg|mp3|wav|wave)/i;

class HTMLAudioElement extends HTMLElement {
  constructor(src) {
    super('audio');
    this.preload = 'auto';
    this.crossOrigin = null;
    this.autoplay = false;
    this.controls = false;
    this.paused = true;
    this.ended = false;
    this.readyState = 0;
    this.error = null;
    this.playbackRate = 1;
    this._src = '';
    this._loop = false;
    this._volume = 1;
    this._muted = false;
    this._duration = NaN;
    this._seek = 0;
    this._waiting = [];
    start();
    this._node = audioNode(MEDIA);
    audioConnect(this._node, DESTINATION);
    if (src) this.src = src;
  }
  canPlayType(type) {
    if (!playable.test(type)) return '';
    return /codecs=/.test(type) ? 'probably' : 'maybe';
  }
  get src() { return this._src; }
  get currentSrc() { return this._src; }
  set src(url) {
    this._src = String(url);
    this.load();
  }
  load() {
    audioMediaPlay(this._node, false);
    playing.delete(this);
    this.readyState = 0;
    this.ended = false;
    this.error = null;
    this._seek = 0;
    this._duration = NaN;
    const wanted = !this.paused || this.autoplay;
    this.paused = !wanted;
    if (this._src !== '') setTimeout(() => this._load(), 0);
  }
  async _load() {
    const src = this._src;
    let bytes = null;
    try {
      bytes = await loadBytes(src);
    } catch {}
    // a newer src took over while this one was read
    if (src !== this._src) return;
    const duration = bytes === null ? -1 : audioMediaOpen(this._node, bytes);
    if (duration < 0) {
      debug(`audio: ${src} ${bytes === null ? 'not found' : 'is not ogg vorbis, mp3 or wav'}`);
      this.error = { code: 4, message: 'media could not be loaded' };
      this.paused = true;
      this._settle(failure('the element has no supported sources', 'NotSupportedError'));
      this.dispatchEvent(new DOMEvent('error'));
      return;
    }
    this._duration = duration > 0 ? duration : Infinity;
    this.readyState = 4;
    audioMediaLoop(this._node, this._loop);
    audioMediaVolume(this._node, this._muted ? 0 : this._volume);
    if (this._seek > 0) audioMediaSeek(this._node, this._seek);
    for (const type of [ 'durationchange', 'loadedmetadata', 'loadeddata', 'canplay', 'canplaythrough' ]) this.dispatchEvent(new DOMEvent(type));
    if (!this.paused) this._begin();
  }
  _begin() {
    audioMediaPlay(this._node, true);
    playing.add(this);
    this.ended = false;
    this._settle(null);
    this.dispatchEvent(new DOMEvent('playing'));
  }
  // play() promises wait for the file: resolved once it sounds, rejected if it can't or is paused first
  _settle(error) {
    const waiting = this._waiting;
    this._waiting = [];
    for (const [ resolve, reject ] of waiting) error === null ? resolve() : reject(error);
  }
  play() {
    if (this.error !== null) return Promise.reject(failure('the element has no supported sources', 'NotSupportedError'));
    return new Promise((resolve, reject) => {
      this._waiting.push([ resolve, reject ]);
      if (this.paused) {
        this.paused = false;
        this.dispatchEvent(new DOMEvent('play'));
      }
      if (this.readyState === 4) this._begin();
    });
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    audioMediaPlay(this._node, false);
    playing.delete(this);
    this._settle(failure('play() was interrupted by pause()', 'AbortError'));
    this.dispatchEvent(new DOMEvent('pause'));
  }
  get duration() { return this._duration; }
  get currentTime() { return this.readyState === 4 ? audioMediaTime(this._node) : this._seek; }
  set currentTime(seconds) {
    this._seek = +seconds;
    if (this.readyState === 4) audioMediaSeek(this._node, +seconds);
  }
  get loop() { return this._loop; }
  set loop(on) {
    this._loop = !!on;
    audioMediaLoop(this._node, this._loop);
  }
  get volume() { return this._volume; }
  set volume(volume) {
    this._volume = +volume;
    audioMediaVolume(this._node, this._muted ? 0 : this._volume);
  }
  get muted() { return this._muted; }
  set muted(on) {
    this._muted = !!on;
    audioMediaVolume(this._node, this._muted ? 0 : this._volume);
  }
  _finished() {
    playing.delete(this);
    this.paused = true;
    this.ended = true;
    this.dispatchEvent(new DOMEvent('ended'));
  }
}

elementFactories.audio = () => new HTMLAudioElement();

// --- per frame: what the mixer finished since the last one

const freed = new Float64Array(96);

export const pollAudio = () => {
  if (!started) return;
  for (;;) {
    const count = audioCollect(freed);
    for (let i = 0; i < count; i++) {
      const node = live.get(freed[i * 3]);
      if (!node) continue;
      live.delete(node._id);
      node._id = 0;
      if (freed[i * 3 + 1] === 1) {
        node._over = true;
        node._outputs = [];
        node.dispatchEvent(new DOMEvent('ended'));
      } else node._params[0]._value = freed[i * 3 + 2];
    }
    if (count * 3 < freed.length) break;
  }
  for (const element of playing) if (audioMediaEnded(element._node)) element._finished();
};

// direct writes, see dom.js
globalThis.AudioContext = AudioContext;
globalThis.webkitAudioContext = AudioContext;
globalThis.AudioNode = AudioNode;
globalThis.AudioParam = AudioParam;
globalThis.AudioBuffer = AudioBuffer;
globalThis.GainNode = GainNode;
globalThis.StereoPannerNode = StereoPannerNode;
globalThis.AudioBufferSourceNode = AudioBufferSourceNode;
globalThis.OscillatorNode = OscillatorNode;
globalThis.MediaElementAudioSourceNode = MediaElementAudioSourceNode;
globalThis.AnalyserNode = AnalyserNode;
globalThis.HTMLAudioElement = HTMLAudioElement;
globalThis.Audio = HTMLAudioElement;
