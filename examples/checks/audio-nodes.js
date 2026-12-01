// The Web Audio nodes that shape sound: one test tone per quarter second, each through a different node.
// The mix tells whether they did:
//   PORTH_AUDIO=off PORTH_AUDIO_DUMP=mix.f32 PORTH_HIDDEN=1 PORTH_ALWAYS_RENDER=1 ./audio-nodes && node scripts/check-audio-nodes.js mix.f32
// With sound on it is a filter sweep to hear at the end. The analyser is checked here, and printed.
const canvas = document.createElement('canvas');
document.body.appendChild(canvas);
const gl = canvas.getContext('webgl2');

const context = new AudioContext();
const SLOT = 0.25;
let slot = 2;
// a sine from the slot's start to its end, into `to`
const tone = (frequency, level, to, from = slot * SLOT, length = SLOT) => {
  const oscillator = new OscillatorNode(context, { frequency }), gain = new GainNode(context, { gain: level });
  oscillator.connect(gain).connect(to);
  oscillator.start(from);
  oscillator.stop(from + length);
};
const next = () => { slot++; };

// 2: untouched, what the filters are measured against
tone(200, 0.25, context.destination);
tone(8000, 0.25, context.destination);
next();

// 3, 4: a low-pass and a high-pass at 1 kHz
for (const type of [ 'lowpass', 'highpass' ]) {
  const filter = new BiquadFilterNode(context, { type, frequency: 1000 });
  filter.connect(context.destination);
  tone(200, 0.25, filter);
  tone(8000, 0.25, filter);
  next();
}

// 5: a peaking filter lifting 200 Hz by 12 dB
const peak = context.createBiquadFilter();
peak.type = 'peaking';
peak.frequency.value = 200;
peak.gain.value = 12;
peak.connect(context.destination);
tone(200, 0.1, peak);
next();

// 6 to 8: a source 5 to the left, then 2 and 4 ahead
for (const [ x, z ] of [ [ -5, 0 ], [ 0, -2 ], [ 0, -4 ] ]) {
  const panner = context.createPanner();
  panner.positionX.value = x;
  panner.positionZ.value = z;
  panner.connect(context.destination);
  tone(440, 0.5, panner);
  next();
}

// 9: the listener moves beside a source and turns to face +x, which puts the source on its left
const beside = new PannerNode(context, { positionX: 10, positionZ: -1 });
beside.connect(context.destination);
tone(440, 0.5, beside);
for (const [ param, value, back ] of [ [ 'positionX', 10, 0 ], [ 'forwardX', 1, 0 ], [ 'forwardZ', 0, -1 ] ]) {
  context.listener[param].setValueAtTime(value, slot * SLOT);
  context.listener[param].setValueAtTime(back, (slot + 1) * SLOT);
}
next();

// 10: linear falloff, halfway from refDistance to maxDistance
const linear = new PannerNode(context, { distanceModel: 'linear', refDistance: 1, maxDistance: 11, positionZ: -6 });
linear.connect(context.destination);
tone(440, 0.5, linear);
next();

// 11: a cone facing away from the listener leaves coneOuterGain
const cone = new PannerNode(context, { positionZ: -1, orientationX: 0, orientationZ: -1, coneInnerAngle: 60, coneOuterAngle: 120, coneOuterGain: 0.25 });
cone.connect(context.destination);
tone(440, 0.5, cone);
next();

// 12: a stereo source hard left keeps its left channel and gains its right one there
const stereo = context.createBuffer(2, 12000, 48000);
for (let i = 0; i < 12000; i++) {
  stereo.getChannelData(0)[i] = 0.25 * Math.sin(2 * Math.PI * 440 * i / 48000);
  stereo.getChannelData(1)[i] = 0.125 * Math.sin(2 * Math.PI * 440 * i / 48000);
}
const stereoSource = new AudioBufferSourceNode(context, { buffer: stereo }), stereoPanner = new PannerNode(context, { positionX: -1 });
stereoSource.connect(stereoPanner).connect(context.destination);
stereoSource.start(slot * SLOT);
next();

// 13: a short burst, heard 100 ms late
const delay = context.createDelay();
delay.delayTime.value = 0.1;
delay.connect(context.destination);
tone(440, 0.5, delay, slot * SLOT, 0.05);
next();

// 14, 15: an echo: the burst again every 50 ms, each 0.4 of the last, through a delay fed back into itself
const echo = context.createDelay(0.5), feedback = context.createGain();
echo.delayTime.value = 0.05;
feedback.gain.value = 0.4;
echo.connect(feedback).connect(echo);
echo.connect(context.destination);
tone(440, 0.5, echo, slot * SLOT, 0.03);
slot += 2;

// 16: a curve that halves, and clips at a quarter
const shaper = context.createWaveShaper();
shaper.curve = new Float32Array([ -0.25, -0.25, 0, 0.25, 0.25 ]);
shaper.connect(context.destination);
tone(440, 0.2, shaper);
next();

// 17: a constant
const constant = context.createConstantSource();
constant.offset.value = 0.3;
constant.connect(context.destination);
constant.start(slot * SLOT);
constant.stop((slot + 1) * SLOT);
next();

// 18 to 21: something to hear: a sawtooth with a low-pass sweeping up
const sweep = new BiquadFilterNode(context, { type: 'lowpass', frequency: 100, Q: 10 });
sweep.frequency.setValueAtTime(100, slot * SLOT);
sweep.frequency.exponentialRampToValueAtTime(8000, (slot + 4) * SLOT);
sweep.connect(context.destination);
const saw = new OscillatorNode(context, { type: 'sawtooth', frequency: 110 }), sawGain = new GainNode(context, { gain: 0.15 });
saw.connect(sawGain).connect(sweep);
saw.start(slot * SLOT);
saw.stop((slot + 4) * SLOT);
slot += 4;

// 22 to 24: nodes the mixer freed once their tone ended, used again: they come back as they were set
tone(440, 0.5, linear);
next();
tone(440, 0.2, shaper);
next();
tone(440, 0.5, delay, slot * SLOT, 0.05);
next();

// 25, 26: one signal through a StereoPannerNode, centred and halfway left
for (const pan of [ 0, -0.5 ]) {
  const panner = new StereoPannerNode(context, { pan });
  panner.connect(context.destination);
  tone(440, 0.5, panner);
  next();
}

// 27: a stereo source through one, centred: as it was
const centred = new AudioBufferSourceNode(context, { buffer: stereo }), centre = context.createStereoPanner();
centred.connect(centre).connect(context.destination);
centred.start(slot * SLOT);
next();

// an analyser hears a tone without being wired to the destination
const analyser = context.createAnalyser();
tone(3000, 0.5, analyser, 0.5, slot * SLOT);
let failed = 0;
const check = (name, got, want, slack) => {
  const ok = Math.abs(got - want) <= slack;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : `, want ${want} within ${slack}`}`);
};
const checkAnalyser = () => {
  const samples = new Float32Array(analyser.fftSize), bytes = new Uint8Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(samples);
  analyser.getByteTimeDomainData(bytes);
  let peak = 0, bytePeak = 0;
  for (let i = 0; i < samples.length; i++) {
    peak = Math.max(peak, Math.abs(samples[i]));
    bytePeak = Math.max(bytePeak, bytes[i]);
  }
  check('analyser peak', peak, 0.5, 0.01);
  check('analyser byte peak', bytePeak, 192, 2);
  analyser.smoothingTimeConstant = 0;
  const decibels = new Float32Array(analyser.frequencyBinCount), levels = new Uint8Array(analyser.frequencyBinCount);
  analyser.getFloatFrequencyData(decibels);
  analyser.getByteFrequencyData(levels);
  let loudest = 0;
  for (let i = 1; i < decibels.length; i++) if (decibels[i] > decibels[loudest]) loudest = i;
  check('analyser loudest bin', loudest, 3000 / (context.sampleRate / analyser.fftSize), 1);
  // a sine of amplitude a reads a / 2 through a Blackman window's gain of 0.42
  check('analyser level in dB', decibels[loudest], 20 * Math.log10(0.5 / 2 * 0.42), 1);
  check('analyser quiet bin is below -90 dB', decibels[loudest + 100] < -90 ? 1 : 0, 1, 0);
  // -100 to -30 dB over 0 to 255: a quarter of the way up at -82.5
  analyser.minDecibels = decibels[loudest] - 17.5;
  analyser.maxDecibels = decibels[loudest] + 52.5;
  analyser.getByteFrequencyData(levels);
  check('analyser byte level', levels[loudest], 63, 1);

  const filter = new BiquadFilterNode(context, { type: 'lowpass', frequency: 1000 });
  const magnitude = new Float32Array(3), phase = new Float32Array(3);
  filter.getFrequencyResponse(new Float32Array([ 100, 1000, 8000 ]), magnitude, phase);
  check('response well below the cutoff', magnitude[0], 1, 0.01);
  check('response at the cutoff, Q of 1 dB', 20 * Math.log10(magnitude[1]), 1, 0.05);
  check('response three octaves above', 20 * Math.log10(magnitude[2]), -39, 3);
  check('phase at the cutoff', phase[1], -Math.PI / 2, 0.01);
};

let checked = false;
const frame = () => {
  requestAnimationFrame(frame);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  if (!checked && context.currentTime > 2) {
    checked = true;
    checkAnalyser();
  }
  if (context.currentTime > slot * SLOT + 0.2) {
    console.log(failed === 0 ? 'audio-nodes: the analyser and the response passed' : `audio-nodes: ${failed} FAILED`);
    process.exit(0);
  }
};
requestAnimationFrame(frame);
