// Web Audio and <audio> over the platform's mixer (platform/porth_audio.c). Nodes here mirror the mixer's by id:
// the compressor and the convolver pass sound through; the rest are mixed.
import {
  audioOpen, audioRate, audioTime, audioSuspend, audioDecode, audioBufferCreate, audioBufferInfo, audioBufferRead, audioBufferWrite,
  audioNode, audioConnect, audioDisconnect, audioParam, audioParamValue, audioSourceBuffer, audioSourceLoop, audioSourceStart,
  audioSourceStop, audioOscillatorType, audioMediaOpen, audioMediaPlay, audioMediaSeek, audioMediaTime, audioMediaLoop,
  audioMediaVolume, audioMediaEnded, audioCollect, audioSetting, audioCurve, audioBiquad, audioAnalyserSamples, audioAnalyserSpectrum,
} from './native.js';
import { readUrl, isRemote } from './resources.js';
import { httpRequest } from './net.js';
import { DOMEvent, DOMEventTarget, HTMLElement, elementFactories } from './dom.js';

const debug = process.env.PORTH_DEBUG ? text => console.error(`porth: ${text}`) : () => {};

// as PORTH_NODE_* in platform/porth_audio.h
const GAIN = 1, PANNER = 2, SOURCE = 3, OSCILLATOR = 4, MEDIA = 5, CONSTANT = 6, BIQUAD = 7, PANNER3D = 8, DELAY = 9, SHAPER = 10, ANALYSER = 11;
const DESTINATION = 1, LISTENER = -1;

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
    // what it is set to apart from its params, by the mixer's index
    this._settings = [];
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
    this._restore();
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
  // what a node made again needs besides its params
  _restore() {
    for (let i = 0; i < this._settings.length; i++) if (this._settings[i] !== undefined) audioSetting(this._id, i, this._settings[i]);
  }
  _set(index, value) {
    this._settings[index] = value;
    if (this._id !== 0) audioSetting(this._id, index, value);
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
  start(when = 0) {
    if (this._started) throw failure('cannot call start more than once', 'InvalidStateError');
    this._started = true;
    if (this._id !== 0) audioSourceStart(this._id, when, 0, -1);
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
}

class ConstantSourceNode extends AudioScheduledSourceNode {
  constructor(context, options) {
    super(context, CONSTANT);
    this.offset = this._param(0, 1, -3.4e38, 3.4e38);
    if (options?.offset !== undefined) this.offset.value = options.offset;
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
const filters = [ 'lowpass', 'highpass', 'bandpass', 'lowshelf', 'highshelf', 'peaking', 'notch', 'allpass' ];

class BiquadFilterNode extends AudioNode {
  constructor(context, options) {
    super(context, BIQUAD);
    this.frequency = this._param(0, 350, 0, 24000);
    this.detune = this._param(1, 0, -3.4e38, 3.4e38);
    this.Q = this._param(2, 1, -3.4e38, 3.4e38);
    this.gain = this._param(3, 0, -3.4e38, 3.4e38);
    this._type = 'lowpass';
    if (options?.type) this.type = options.type;
    for (const name of [ 'frequency', 'detune', 'Q', 'gain' ]) if (options?.[name] !== undefined) this[name].value = options[name];
  }
  get type() { return this._type; }
  set type(name) {
    if (!filters.includes(name)) return;
    this._type = name;
    this._set(0, filters.indexOf(name));
  }
  /** The filter's gain and phase shift at each frequency, for its params as they are now. */
  getFrequencyResponse(frequencyHz, magResponse, phaseResponse) {
    const c = new Float64Array(5), rate = this.context.sampleRate;
    audioBiquad(filters.indexOf(this._type), this.frequency.value, this.detune.value, this.Q.value, this.gain.value, c);
    for (let i = 0; i < frequencyHz.length; i++) {
      const w = 2 * Math.PI * frequencyHz[i] / rate;
      if (!(w >= 0 && w <= Math.PI)) {
        magResponse[i] = phaseResponse[i] = NaN;
        continue;
      }
      // b0 + b1 z^-1 + b2 z^-2 over 1 + a1 z^-1 + a2 z^-2, at z = e^jw
      const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
      const upRe = c[0] + c[1] * c1 + c[2] * c2, upIm = -c[1] * s1 - c[2] * s2;
      const downRe = 1 + c[3] * c1 + c[4] * c2, downIm = -c[3] * s1 - c[4] * s2;
      magResponse[i] = Math.hypot(upRe, upIm) / Math.hypot(downRe, downIm);
      phaseResponse[i] = Math.atan2(upIm, upRe) - Math.atan2(downIm, downRe);
    }
  }
}

/** Where the listener is and faces. One for the program: every context has the same. */
class AudioListener {
  constructor() {
    const target = { _id: LISTENER, _ensure: () => LISTENER };
    const names = [ 'positionX', 'positionY', 'positionZ', 'forwardX', 'forwardY', 'forwardZ', 'upX', 'upY', 'upZ' ];
    const values = [ 0, 0, 0, 0, 0, -1, 0, 1, 0 ];
    for (let i = 0; i < 9; i++) this[names[i]] = new AudioParam(target, i, values[i], -3.4e38, 3.4e38);
  }
  setPosition(x, y, z) {
    this.positionX.value = x;
    this.positionY.value = y;
    this.positionZ.value = z;
  }
  setOrientation(x, y, z, upX, upY, upZ) {
    this.forwardX.value = x;
    this.forwardY.value = y;
    this.forwardZ.value = z;
    this.upX.value = upX;
    this.upY.value = upY;
    this.upZ.value = upZ;
  }
}

const listener = new AudioListener();

const distanceModels = [ 'linear', 'inverse', 'exponential' ];
// PannerNode's plain properties, in the order of the mixer's settings after the distance model
const pannerNumbers = [ 'refDistance', 'maxDistance', 'rolloffFactor', 'coneInnerAngle', 'coneOuterAngle', 'coneOuterGain' ];

class PannerNode extends AudioNode {
  constructor(context, options) {
    super(context, PANNER3D);
    this.positionX = this._param(0, 0, -3.4e38, 3.4e38);
    this.positionY = this._param(1, 0, -3.4e38, 3.4e38);
    this.positionZ = this._param(2, 0, -3.4e38, 3.4e38);
    this.orientationX = this._param(3, 1, -3.4e38, 3.4e38);
    this.orientationY = this._param(4, 0, -3.4e38, 3.4e38);
    this.orientationZ = this._param(5, 0, -3.4e38, 3.4e38);
    // kept for the page to read back: sound is placed by equal power either way
    this.panningModel = options?.panningModel ?? 'equalpower';
    // the mixer's defaults: what the properties read until set
    this._settings = [ 1, 1, 10000, 1, 360, 360, 0 ];
    if (options?.distanceModel) this.distanceModel = options.distanceModel;
    for (const name of pannerNumbers) if (options?.[name] !== undefined) this[name] = options[name];
    for (const name of [ 'positionX', 'positionY', 'positionZ', 'orientationX', 'orientationY', 'orientationZ' ]) if (options?.[name] !== undefined) this[name].value = options[name];
  }
  get distanceModel() { return distanceModels[this._settings[0]]; }
  set distanceModel(name) { if (distanceModels.includes(name)) this._set(0, distanceModels.indexOf(name)); }
  get refDistance() { return this._settings[1]; }
  set refDistance(value) { this._set(1, +value); }
  get maxDistance() { return this._settings[2]; }
  set maxDistance(value) { this._set(2, +value); }
  get rolloffFactor() { return this._settings[3]; }
  set rolloffFactor(value) { this._set(3, +value); }
  get coneInnerAngle() { return this._settings[4]; }
  set coneInnerAngle(value) { this._set(4, +value); }
  get coneOuterAngle() { return this._settings[5]; }
  set coneOuterAngle(value) { this._set(5, +value); }
  get coneOuterGain() { return this._settings[6]; }
  set coneOuterGain(value) { this._set(6, +value); }
  setPosition(x, y, z) {
    this.positionX.value = x;
    this.positionY.value = y;
    this.positionZ.value = z;
  }
  setOrientation(x, y, z) {
    this.orientationX.value = x;
    this.orientationY.value = y;
    this.orientationZ.value = z;
  }
}

class DelayNode extends AudioNode {
  constructor(context, options) {
    super(context, DELAY);
    const longest = options?.maxDelayTime ?? 1;
    this.delayTime = this._param(0, 0, 0, longest);
    // sizes the mixer's delay line
    this._set(0, longest);
    if (options?.delayTime !== undefined) this.delayTime.value = options.delayTime;
  }
}

class WaveShaperNode extends AudioNode {
  constructor(context, options) {
    super(context, SHAPER);
    this._curve = null;
    // kept for the page to read back: the curve is applied at the mix's rate
    this.oversample = options?.oversample ?? 'none';
    if (options?.curve) this.curve = options.curve;
  }
  get curve() { return this._curve; }
  set curve(curve) {
    this._curve = curve ? new Float32Array(curve) : null;
    if (this._id !== 0) audioCurve(this._id, this._curve);
  }
  _restore() {
    super._restore();
    if (this._curve !== null) audioCurve(this._id, this._curve);
  }
}

// compressor and convolver: a gain of 1, with the params a page expects to find
class PassNode extends AudioNode {
  constructor(context, params) {
    super(context, GAIN);
    this._params.push(new AudioParam(this, 0, 1, 1, 1));
    for (const name in params) this[name] = new AudioParam(null, 0, params[name], -3.4e38, 3.4e38);
  }
}

// a compressor and a convolver pass sound through unchanged (no limiter, no reverb), constructed either way
class DynamicsCompressorNode extends PassNode {
  constructor(context, options) {
    super(context, {
      threshold: options?.threshold ?? -24, knee: options?.knee ?? 30, ratio: options?.ratio ?? 12,
      attack: options?.attack ?? 0.003, release: options?.release ?? 0.25,
    });
    this.reduction = 0;
  }
}
class ConvolverNode extends PassNode {
  constructor(context, options) {
    super(context, {});
    this.buffer = options?.buffer ?? null;
    this.normalize = !options?.disableNormalization;
  }
}

class AnalyserNode extends AudioNode {
  constructor(context, options) {
    super(context, ANALYSER);
    this._fftSize = 2048;
    this.minDecibels = options?.minDecibels ?? -100;
    this.maxDecibels = options?.maxDecibels ?? -30;
    this.smoothingTimeConstant = options?.smoothingTimeConstant ?? 0.8;
    // the spectrum as last read, which the next reading is smoothed against
    this._smoothed = null;
    this._samples = null;
    this._bins = null;
    if (options?.fftSize) this.fftSize = options.fftSize;
  }
  get fftSize() { return this._fftSize; }
  set fftSize(size) {
    if (size < 32 || size > 32768 || (size & (size - 1)) !== 0) throw failure('fftSize must be a power of two from 32 to 32768', 'IndexSizeError');
    this._fftSize = size;
    this._smoothed = null;
    this._samples = null;
    this._bins = null;
  }
  get frequencyBinCount() { return this._fftSize / 2; }
  // the newest fftSize samples; all zero while the mixer has freed the node for want of an input
  _read() {
    const samples = this._samples ??= new Float32Array(this._fftSize);
    if (this._id === 0) samples.fill(0);
      else audioAnalyserSamples(this._id, samples);
    return samples;
  }
  _spectrum() {
    const bins = this._fftSize / 2, now = this._bins ??= new Float32Array(bins), k = this.smoothingTimeConstant;
    if (this._id === 0) now.fill(0);
      else audioAnalyserSpectrum(this._id, this._fftSize, now);
    const smoothed = this._smoothed ??= new Float32Array(bins);
    for (let i = 0; i < bins; i++) smoothed[i] = k * smoothed[i] + (1 - k) * now[i];
    return smoothed;
  }
  getFloatTimeDomainData(array) {
    const samples = this._read(), count = Math.min(array.length, samples.length);
    for (let i = 0; i < count; i++) array[i] = samples[i];
  }
  getByteTimeDomainData(array) {
    const samples = this._read(), count = Math.min(array.length, samples.length);
    for (let i = 0; i < count; i++) array[i] = Math.max(0, Math.min(255, Math.floor(128 * (1 + samples[i]))));
  }
  getFloatFrequencyData(array) {
    const spectrum = this._spectrum(), count = Math.min(array.length, spectrum.length);
    for (let i = 0; i < count; i++) array[i] = 20 * Math.log10(spectrum[i]);
  }
  getByteFrequencyData(array) {
    const spectrum = this._spectrum(), count = Math.min(array.length, spectrum.length), low = this.minDecibels, scale = 255 / (this.maxDecibels - low);
    for (let i = 0; i < count; i++) array[i] = Math.max(0, Math.min(255, Math.floor(scale * (20 * Math.log10(spectrum[i]) - low))));
  }
}

const contexts = new Set();

class AudioContext extends DOMEventTarget {
  constructor(options) {
    super();
    start();
    this.sampleRate = audioRate();
    this.destination = new AudioDestinationNode(this);
    this.listener = listener;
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
  createBiquadFilter() { return new BiquadFilterNode(this); }
  createDynamicsCompressor() { return new DynamicsCompressorNode(this); }
  createDelay(maxDelayTime) { return new DelayNode(this, { maxDelayTime }); }
  createPanner() { return new PannerNode(this); }
  createWaveShaper() { return new WaveShaperNode(this); }
  createConvolver() { return new ConvolverNode(this); }
  createAnalyser() { return new AnalyserNode(this); }
  createConstantSource() { return new ConstantSourceNode(this); }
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

// an offline context decodes and makes buffers, which pages use it for when they want another sample rate; nothing
// renders offline, so startRendering refuses
class OfflineAudioContext extends DOMEventTarget {
  constructor(numberOfChannels, length, sampleRate) {
    super();
    const options = typeof numberOfChannels === 'object' ? numberOfChannels : { numberOfChannels, length, sampleRate };
    this.sampleRate = options.sampleRate ?? audioRate();
    this.length = options.length ?? 0;
    this.numberOfChannels = options.numberOfChannels ?? 1;
    this.currentTime = 0;
    this.state = 'suspended';
    this.oncomplete = null;
  }
  decodeAudioData(data, onDecoded, onError) { return AudioContext.prototype.decodeAudioData.call(this, data, onDecoded, onError); }
  createBuffer(numberOfChannels, length, sampleRate) { return new AudioBuffer({ numberOfChannels, length, sampleRate }); }
  startRendering() { return Promise.reject(failure('OfflineAudioContext cannot render here', 'NotSupportedError')); }
}

// --- <audio>

const playable = /(ogg|vorbis|mpeg|mp3|wav|wave)/i;
// codecs with no decoder here, whatever container names them: audio/ogg; codecs="opus" is no Vorbis
const unplayable = /(opus|flac|mp4a|aac|alac)/i;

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
    if (!playable.test(type) || unplayable.test(type)) return '';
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

// as PORTH_AUDIO_FREED: an id, a reason and six param values for each node freed
const FREED = 8;
const freed = new Float64Array(FREED * 16);

export const pollAudio = () => {
  if (!started) return;
  for (;;) {
    const count = audioCollect(freed);
    for (let i = 0; i < count; i++) {
      const at = i * FREED, node = live.get(freed[at]);
      if (!node) continue;
      live.delete(node._id);
      node._id = 0;
      if (freed[at + 1] === 1) {
        node._over = true;
        node._outputs = [];
        node.dispatchEvent(new DOMEvent('ended'));
      } else for (const param of node._params) param._value = freed[at + 2 + param._slot];
    }
    if (count * FREED < freed.length) break;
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
globalThis.ConstantSourceNode = ConstantSourceNode;
globalThis.BiquadFilterNode = BiquadFilterNode;
globalThis.PannerNode = PannerNode;
globalThis.AudioListener = AudioListener;
globalThis.DelayNode = DelayNode;
globalThis.WaveShaperNode = WaveShaperNode;
globalThis.ConvolverNode = ConvolverNode;
globalThis.DynamicsCompressorNode = DynamicsCompressorNode;
globalThis.OfflineAudioContext = OfflineAudioContext;
globalThis.HTMLAudioElement = HTMLAudioElement;
globalThis.Audio = HTMLAudioElement;
