const canvas = document.createElement('canvas');
document.body.appendChild(canvas);
const gl = canvas.getContext('webgl2');
canvas.addEventListener('click', () => canvas.requestPointerLock());
document.addEventListener('pointerlockchange', () => console.log('lock', document.pointerLockElement === canvas));
addEventListener('blur', () => console.log('blur', document.hasFocus()));
addEventListener('focus', () => console.log('focus', document.hasFocus()));
addEventListener('pagehide', () => { console.log('pagehide'); localStorage.setItem('saved-on-unload', 'yes'); });
console.log('start', document.hasFocus(), localStorage.getItem('saved-on-unload'), localStorage.key(0), localStorage.key(5));
const frame = () => {
  requestAnimationFrame(frame);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
};
requestAnimationFrame(frame);
