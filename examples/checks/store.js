const canvas = document.createElement('canvas');
document.body.appendChild(canvas);
const gl = canvas.getContext('webgl2');
const runs = Number(localStorage.getItem('runs') ?? 0) + 1;
console.log('run', runs, 'keys', localStorage.length, localStorage.getItem('späß "q"'), sessionStorage.getItem('s'));
localStorage.setItem('runs', runs);
localStorage.setItem('späß "q"', JSON.stringify({ a: [ 1, 2 ], t: 'üñí\n' }));
sessionStorage.setItem('s', 1);
if (runs === 3) localStorage.removeItem('runs');
let n = 0;
const frame = () => {
  requestAnimationFrame(frame);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  if (++n === 5) localStorage.setItem('late', n);
};
requestAnimationFrame(frame);
