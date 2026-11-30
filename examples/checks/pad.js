const canvas = document.createElement('canvas');
document.body.appendChild(canvas);
const gl = canvas.getContext('webgl2');
addEventListener('gamepadconnected', e => console.log('connected', e.gamepad.index, e.gamepad.id, e.gamepad.mapping));
let last = '', n = 0; console.log(navigator.userAgent, navigator.platform, globalThis.navigator.maxTouchPoints);
const frame = () => {
  requestAnimationFrame(frame);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  n++;
  const pad = window.navigator.getGamepads()[0];
  if (!pad) return;
  if (n === 40) pad.vibrationActuator.playEffect('dual-rumble', { duration: 50, strongMagnitude: 1, weakMagnitude: 0.5 }).then(x => console.log('rumble', x));
  let line = '';
  for (const b of pad.buttons) line += b.value.toFixed(2) + (b.pressed ? '! ' : ' ');
  line += '|';
  for (const a of pad.axes) line += ' ' + a.toFixed(2);
  if (line !== last) { last = line; console.log(n, line); }
};
requestAnimationFrame(frame);
