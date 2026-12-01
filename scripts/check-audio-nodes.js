#!/usr/bin/env node
// Measures the mix examples/checks/audio-nodes.js makes: what each node did to its test tone.
//
//   node scripts/check-audio-nodes.js mix.f32
//
// mix.f32 is PORTH_AUDIO_DUMP's file: 48 kHz stereo floats, from the mixer's time 0. The slots are the page's.
import fs from 'node:fs';

const RATE = 48000, SLOT = 0.25;
const bytes = fs.readFileSync(process.argv[2]);
const mix = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 2);

// a tone's amplitude in one channel over [from, to) seconds: the signal's projection onto that frequency
const amplitude = (channel, frequency, from, to) => {
  const first = Math.round(from * RATE), last = Math.round(to * RATE);
  let re = 0, im = 0;
  for (let i = first; i < last; i++) {
    const v = mix[i * 2 + channel] ?? 0;
    re += v * Math.cos(2 * Math.PI * frequency * i / RATE);
    im += v * Math.sin(2 * Math.PI * frequency * i / RATE);
  }
  return 2 * Math.hypot(re, im) / (last - first);
};
// within a slot, clear of its edges
const inSlot = (slot, channel, frequency) => amplitude(channel, frequency, slot * SLOT + 0.05, (slot + 1) * SLOT - 0.05);
const mean = (channel, from, to) => {
  let sum = 0;
  for (let i = Math.round(from * RATE); i < Math.round(to * RATE); i++) sum += mix[i * 2 + channel] ?? 0;
  return sum / Math.round((to - from) * RATE);
};
const dB = ratio => 20 * Math.log10(ratio);

let failed = 0;
const check = (name, got, want, slack) => {
  const ok = Math.abs(got - want) <= slack;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got.toFixed(4)}${ok ? '' : `, want ${want} within ${slack}`}`);
};
const below = (name, got, limit) => {
  const ok = got < limit;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got.toFixed(4)}${ok ? '' : `, want below ${limit}`}`);
};

check('untouched 200 Hz', inSlot(2, 0, 200), 0.25, 0.005);
check('untouched 8 kHz', inSlot(2, 0, 8000), 0.25, 0.005);
check('low-pass keeps 200 Hz, dB', dB(inSlot(3, 0, 200) / 0.25), 0, 0.5);
// 12 dB an octave, three octaves up
check('low-pass cuts 8 kHz, dB', dB(inSlot(3, 0, 8000) / 0.25), -39, 3);
check('high-pass keeps 8 kHz, dB', dB(inSlot(4, 1, 8000) / 0.25), 0, 0.5);
check('high-pass cuts 200 Hz, dB', dB(inSlot(4, 1, 200) / 0.25), -28, 3);
check('peaking lifts 200 Hz, dB', dB(inSlot(5, 0, 200) / 0.1), 12, 0.3);

// inverse falloff from refDistance 1: a fifth at 5, a half at 2, a quarter at 4
check('5 to the left, left channel', inSlot(6, 0, 440), 0.5 / 5, 0.003);
below('5 to the left, right channel', inSlot(6, 1, 440), 0.001);
check('2 ahead, left', inSlot(7, 0, 440), 0.5 / 2 * Math.SQRT1_2, 0.003);
check('2 ahead, right', inSlot(7, 1, 440), 0.5 / 2 * Math.SQRT1_2, 0.003);
check('4 ahead is half of 2 ahead', inSlot(8, 0, 440) / inSlot(7, 0, 440), 0.5, 0.01);
check('listener turned: source on its left', inSlot(9, 0, 440), 0.5, 0.005);
below('listener turned: nothing on its right', inSlot(9, 1, 440), 0.001);
check('listener back: the next slot is centred', inSlot(10, 0, 440) / inSlot(10, 1, 440), 1, 0.01);
check('linear falloff, halfway', inSlot(10, 0, 440), 0.5 * 0.5 * Math.SQRT1_2, 0.003);
check('cone facing away', inSlot(11, 0, 440), 0.5 * 0.25 * Math.SQRT1_2, 0.003);
check('stereo hard left, left channel holds both', inSlot(12, 0, 440), 0.25 + 0.125, 0.003);
below('stereo hard left, right channel', inSlot(12, 1, 440), 0.001);

const at = 13 * SLOT;
below('delay: silent before 100 ms', amplitude(0, 440, at, at + 0.09), 0.001);
check('delay: the burst from 100 ms', amplitude(0, 440, at + 0.105, at + 0.145), 0.5, 0.01);
below('delay: silent after it', amplitude(0, 440, at + 0.16, at + 0.24), 0.001);
const echo = 14 * SLOT;
check('echo: first repeat', amplitude(0, 440, echo + 0.055, echo + 0.075), 0.5, 0.01);
check('echo: second repeat at 0.4', amplitude(0, 440, echo + 0.105, echo + 0.125), 0.2, 0.01);
check('echo: third at 0.16', amplitude(0, 440, echo + 0.155, echo + 0.175), 0.08, 0.01);

// 0.2 in comes out 0.1: the curve halves, and never clips at this level
check('wave shaper halves', inSlot(16, 0, 440), 0.1, 0.002);
check('constant source', mean(0, 17 * SLOT + 0.02, 18 * SLOT - 0.02), 0.3, 0.001);
check('constant source, right', mean(1, 17 * SLOT + 0.02, 18 * SLOT - 0.02), 0.3, 0.001);
below('constant source ends', Math.abs(mean(0, 22 * SLOT + 0.05, 22 * SLOT + 0.15)), 0.001);

// the sweep opens up: the saw's 20th harmonic is far above the cutoff at first and below it at the end
const early = amplitude(0, 2200, 18 * SLOT + 0.02, 18 * SLOT + 0.2), late = amplitude(0, 2200, 21.5 * SLOT, 22 * SLOT - 0.02);
below('sweep: a high harmonic is cut at first', early, 0.001);
check('sweep: and through at the end', late, 0.15 * 2 / Math.PI / 20, 0.002);

check('a freed panner comes back as set', inSlot(22, 0, 440), 0.5 * 0.5 * Math.SQRT1_2, 0.003);
check('a freed shaper keeps its curve', inSlot(23, 0, 440), 0.1, 0.002);
below('a freed delay still delays', amplitude(0, 440, 24 * SLOT, 24 * SLOT + 0.09), 0.001);
check('and plays what it held', amplitude(0, 440, 24 * SLOT + 0.105, 24 * SLOT + 0.145), 0.5, 0.01);

// one signal is 3 dB down in each speaker at the centre, as in a browser
check('stereo panner, mono centred, left', inSlot(25, 0, 440), 0.5 * Math.SQRT1_2, 0.003);
check('stereo panner, mono centred, right', inSlot(25, 1, 440), 0.5 * Math.SQRT1_2, 0.003);
check('stereo panner, mono halfway left, left', inSlot(26, 0, 440), 0.5 * Math.cos(Math.PI / 8), 0.003);
check('stereo panner, mono halfway left, right', inSlot(26, 1, 440), 0.5 * Math.sin(Math.PI / 8), 0.003);
check('stereo panner, stereo centred, left', inSlot(27, 0, 440), 0.25, 0.003);
check('stereo panner, stereo centred, right', inSlot(27, 1, 440), 0.125, 0.003);

console.log(failed === 0 ? 'audio nodes: all passed' : `audio nodes: ${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
