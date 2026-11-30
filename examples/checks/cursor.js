const canvas = document.createElement('canvas');
document.body.appendChild(canvas);
const gl = canvas.getContext('webgl2');
const steps = [ 'pointer', 'pointer', 'url(a.png) 4 4, Crosshair', 'none', '', 'made-up' ];
let n = 0;
const frame = () => {
  requestAnimationFrame(frame);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  if (++n % 5 === 0 && n / 5 <= steps.length) canvas.style.cursor = steps[n / 5 - 1];
  if (n === 40) { canvas.style.removeProperty('cursor'); const wrap = document.createElement('div'); wrap.style.cursor = 'grab'; document.body.appendChild(wrap); wrap.appendChild(canvas); }
  if (n === 45) { canvas.parentNode.style.cursor = ''; document.body.style.cursor = 'text'; }
};
requestAnimationFrame(frame);
