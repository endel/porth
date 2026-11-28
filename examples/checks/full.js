const canvas = document.createElement('canvas');
document.body.appendChild(canvas);
const gl = canvas.getContext('webgl2');
canvas.addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen(); else canvas.requestFullscreen().then(() => console.log('resolved at', innerWidth));
});
document.addEventListener('fullscreenchange', e => console.log('fullscreen', document.fullscreenElement === canvas, document.fullscreenElement && document.fullscreenElement.tagName, innerWidth, innerHeight));
addEventListener('resize', () => console.log('resize', innerWidth, innerHeight));
addEventListener('keydown', e => console.log('key', e.code));
const frame = () => {
  requestAnimationFrame(frame);
  gl.clearColor(0.2, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
};
requestAnimationFrame(frame);
