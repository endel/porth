// The page's own elements over the canvas (runtime/overlay.js): a HUD of HTML and CSS a browser game would have, over
// a WebGL canvas that fills the window. Layout (flex, absolute positions), text, gradients, rounded corners, shadows,
// opacity, an SVG image, a 2d canvas in the page, :hover, transforms, aspect-ratio, a frame counter and a meter that change
// every frame (made again alone, not the page), and a button that takes clicks while the canvas takes the rest.
//
//   porth build examples/checks/html.js -o out
//   PORTH_INPUT="30 move 560 560; 40 press 0; 42 release 0; 50 move 800 560; 52 press 0; 54 release 0" PORTH_DUMP=html.ppm PORTH_DUMP_AT=70 ./out/html
// prints the button pressed, then the canvas clicked: the button is centred by a transform, so x 560 is on it and x 800,
// where it would be without, is not. html.ppm shows the HUD over the blue canvas, the button pressed once.
document.title = 'HTML over the canvas';

const style = document.createElement('style');
style.textContent = `
  :root { --gold: #f7c97e; --ink: #2b2733; }
  body { margin: 0; font-family: sans-serif; }
  .hud { position: fixed; left: 0; top: 0; right: 0; bottom: 0; }
  .bar { position: absolute; left: 24px; right: 24px; top: 20px; display: flex; justify-content: space-between; align-items: center; }
  .title { font-size: 34px; font-weight: bold; color: white; }
  .chip { padding: 6px 14px; border-radius: 999px; background: rgba(43, 39, 51, 0.7); color: var(--gold); font-size: 16px; transform: rotate(-4deg); }
  .panel { position: absolute; left: 24px; top: 90px; width: 300px; padding: 16px; border-radius: 14px;
    background: linear-gradient(180deg, #fbf6ea, #e6dccb); box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35); color: var(--ink); }
  .panel h2 { margin: 0 0 8px 0; font-size: 20px; }
  .row { display: flex; align-items: center; gap: 10px; margin-top: 6px; }
  .meter { flex: 1; height: 10px; border-radius: 5px; background: #d8ccb6; }
  .meter i { display: block; height: 10px; border-radius: 5px; background: #6f9a4f; }
  .faded { opacity: 0.5; }
  .go { position: absolute; left: 50%; top: 530px; transform: translateX(-50%); width: 200px; height: 56px; border: 3px solid var(--ink); border-radius: 28px;
    background: var(--gold); color: var(--ink); font-size: 22px; font-weight: bold; text-align: center; line-height: 50px; cursor: pointer; }
  .go:hover { background: #ffe2a8; }
  .said { position: absolute; left: 24px; bottom: 24px; color: white; font-size: 18px; }
  .wide { position: absolute; right: 24px; top: 230px; width: 120px; aspect-ratio: 2 / 1; border-radius: 10px; background: rgba(251, 246, 234, 0.85); }
`;
document.head.appendChild(style);

const canvas = document.createElement('canvas');
canvas.width = innerWidth * devicePixelRatio;
canvas.height = innerHeight * devicePixelRatio;
document.body.appendChild(canvas);
const gl = canvas.getContext('webgl2');
let canvasClicks = 0;
canvas.addEventListener('click', () => {
  canvasClicks++;
  console.log('html: the canvas was clicked');
});

const icon = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#e8743b"/><path d="M7 12l3 3 7-7" stroke="white" stroke-width="2.5" fill="none" stroke-linecap="round"/></svg>');

const hud = document.createElement('div');
hud.className = 'hud';
hud.innerHTML = `
  <div class="bar"><div class="title">Wings over porth</div><div class="chip">3 birds on the island</div></div>
  <div class="panel">
    <h2>Needs</h2>
    <div class="row"><img src="${icon}" width="24" height="24"><span>Food</span><div class="meter"><i style="width: 70%"></i></div></div>
    <div class="row faded"><img src="${icon}" width="24" height="24"><span>Water</span><div class="meter"><i id="water" style="width: 35%"></i></div></div>
    <div class="row">frame <b id="frames">0</b></div>
  </div>
  <div class="go" id="go">Fly</div>
  <div class="said" id="said">not pressed yet</div>
  <div class="wide"></div>`;
document.body.appendChild(hud);

// a 2d canvas in the page: a minimap
const map = document.createElement('canvas');
map.width = 120;
map.height = 120;
map.style.position = 'absolute';
map.style.right = '24px';
map.style.top = '90px';
map.style.borderRadius = '60px';
hud.appendChild(map);
const ctx = map.getContext('2d');

let presses = 0;
document.getElementById('go').addEventListener('click', () => {
  presses++;
  document.getElementById('said').textContent = `pressed ${presses} time${presses === 1 ? '' : 's'}`;
  console.log(`html: the button was pressed (${presses})`);
});

const frames = document.getElementById('frames'), water = document.getElementById('water');
let t = 0, count = 0;
const frame = () => {
  t += 1 / 60;
  frames.textContent = String(++count);
  water.style.width = `${35 + 30 * Math.sin(t)}%`;
  gl.clearColor(0.18, 0.36 + 0.05 * Math.sin(t), 0.62, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  ctx.fillStyle = '#7fae5a';
  ctx.fillRect(0, 0, 120, 120);
  ctx.fillStyle = '#3d7fc4';
  ctx.beginPath();
  ctx.arc(60 + 30 * Math.cos(t), 60 + 30 * Math.sin(t), 12, 0, Math.PI * 2);
  ctx.fill();
  requestAnimationFrame(frame);
};
requestAnimationFrame(frame);
