const canvas = document.createElement('canvas');
document.body.appendChild(canvas);
const gl = canvas.getContext('webgl2');
canvas.addEventListener('click', () => canvas.requestPointerLock());
document.addEventListener('pointerlockchange', () => console.log('lock', document.pointerLockElement === canvas));
canvas.addEventListener('mousemove', e => console.log('move', e.clientX, e.clientY, e.movementX, e.movementY));
addEventListener('keydown', e => console.log('key', e.code));
const frame = () => {
  requestAnimationFrame(frame);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
};
requestAnimationFrame(frame);
