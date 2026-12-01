// fillText's glyph cache against plutovg's own drawing of the same string: the cache serves upright text in a plain
// colour, and a transform a hair off upright (invisible at this size) sends the same call down plutovg's path.
// Prints one line per case with the largest difference between the two, out of 255.
const canvas = document.createElement('canvas');
canvas.width = 512;
canvas.height = 128;
document.body.appendChild(canvas);
const context = canvas.getContext('2d');
let failed = 0;

const draw = (set, text, x, y, skew) => {
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalAlpha = 1;
  context.clearRect(0, 0, 512, 128);
  context.fillStyle = '#204060';
  context.fillRect(0, 0, 256, 128);
  set();
  context.transform(1, 0, skew, 1, 0, 0);
  context.fillText(text, x, y);
  context.setTransform(1, 0, 0, 1, 0, 0);
  return context.getImageData(0, 0, 512, 128).data;
};
// both as premultiplied bytes: a pixel barely covered has any colour at all once its alpha is divided out
const premultiplied = data => {
  for (let i = 0; i < data.length; i += 4) for (let k = 0; k < 3; k++) data[i + k] = Math.round(data[i + k] * data[i + 3] / 255);
  return data;
};
const compare = (name, set, text, x, y, limit) => {
  const bare = draw(set, '', x, y, 0), cached = premultiplied(draw(set, text, x, y, 0)), drawn = premultiplied(draw(set, text, x, y, 1e-7));
  premultiplied(bare);
  let worst = 0, inked = 0, total = 0;
  for (let i = 0; i < cached.length; i += 4) {
    let d = 0;
    for (let k = 0; k < 4; k++) d = Math.max(d, Math.abs(cached[i + k] - drawn[i + k]));
    if (d > worst) worst = d;
    total += d;
    if (drawn[i] !== bare[i] || drawn[i + 3] !== bare[i + 3]) inked++;
  }
  // the mean is over what the text covers: a lost glyph or a shifted line shows there, not in the worst pixel
  const mean = total / Math.max(inked, 1);
  // a third: a string of thin stems (l, f, i, t) runs twice the mean of one of round letters
  const ok = worst <= limit && mean <= limit / 3 && inked > 20;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: worst ${worst}, mean ${mean.toFixed(2)} over ${inked} pixels`);
};

// each glyph is drawn at the nearest quarter pixel to its pen, an eighth off at most: an edge pixel may differ by
// that much coverage, and by twice that when the line is between pixels too. The first glyph of a string on a whole
// pixel is exact.
const plain = () => { context.font = '14px sans-serif'; context.fillStyle = '#fff'; context.globalAlpha = 1; };
const NEAR = 40;
compare('one glyph on a whole pixel', () => { plain(); context.font = '64px sans-serif'; }, '@', 300, 80, 2);
compare('a string', plain, '60 FPS (0-60) Wq', 300, 40, NEAR);
compare('over a background', plain, 'Score 1234567890', 20, 40, NEAR);
compare('across the edge of the background', plain, 'half and half, split', 200, 60, NEAR);
compare('off the left and top edges', plain, 'clipped by the canvas', -20, 6, NEAR);
compare('off the right edge', plain, 'clipped by the canvas', 440, 120, NEAR);
compare('between pixels', plain, 'quarter-pixel pen', 300.37, 40.6, 2 * NEAR);
compare('translucent colour', () => { plain(); context.fillStyle = 'rgba(255, 128, 0, 0.5)'; }, 'translucent', 220, 40, NEAR);
compare('globalAlpha', () => { plain(); context.globalAlpha = 0.3; }, 'global alpha', 220, 40, NEAR);
compare('bold and large', () => { plain(); context.font = 'bold 48px sans-serif'; }, 'Big 48', 230, 70, NEAR);
compare('scaled', () => { plain(); context.scale(2, 2); }, 'scaled twice', 130, 30, NEAR);
compare('aligned', () => { plain(); context.textAlign = 'center'; context.textBaseline = 'middle'; }, 'centred', 256, 64, 2 * NEAR);
context.textAlign = 'left';
context.textBaseline = 'alphabetic';
// the same string again, from the cache this time
compare('again', plain, '60 FPS (0-60) Wq', 300, 40, NEAR);

// a clip keeps text out, and stops doing so once restored
const inkAt = () => {
  const data = context.getImageData(256, 0, 256, 128).data;
  let n = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) n++;
  return n;
};
context.setTransform(1, 0, 0, 1, 0, 0);
context.clearRect(0, 0, 512, 128);
plain();
context.save();
context.beginPath();
context.rect(0, 0, 10, 128);
context.clip();
context.save();
context.fillText('behind the clip', 300, 40);
context.restore();
context.fillText('behind the clip', 300, 60);
const clipped = inkAt();
context.restore();
context.fillText('past the clip', 300, 80);
const shown = inkAt();
const clipOk = clipped === 0 && shown > 20;
if (!clipOk) failed++;
console.log(`${clipOk ? 'ok  ' : 'FAIL'} a clip keeps text out: ${clipped} pixels inside it, ${shown} after restore`);

console.log(failed === 0 ? 'text: all passed' : `text: ${failed} FAILED`);
process.exit(0);
