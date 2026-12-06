// The page changed every way a framework or a game changes it, a few times a second, for PORTH_DOM_CHECK=1 to compare
// what runtime/overlay.js writes from the DOM's marks with the whole page written each frame (runtime/dom-changes.js):
// text data and nodeValue, textContent, className, classList, setAttribute, dataset, id, style properties, setProperty
// with custom properties, cssText, el.style =, innerHTML, keyed reorders, moves between parents, removal, a canvas
// drawn each frame and one given its context once in the page, the body's own children, a table cell, an SVG, a
// stylesheet's text and the root's attributes.
//
//   porth build examples/checks/dom-changes.js -o out
//   PORTH_DOM_CHECK=1 PORTH_HIDDEN=1 PORTH_DUMP_AT=900 ./out/dom-changes
// prints a check line every 600 frames: no change missed, none wrong.
document.title = 'DOM changes';

const style = document.createElement('style');
style.textContent = `
  body { margin: 0; font-family: sans-serif; color: white; }
  .hud { position: fixed; left: 16px; top: 16px; width: 520px; }
  .row { display: flex; gap: 8px; margin: 4px 0; }
  .row > * { padding: 2px 6px; border-radius: 4px; background: #333; }
  .on { background: #6f9a4f !important; }
  [data-state=open] { outline: 2px solid gold; }
  .meter { height: 8px; background: #555; }
  .meter i { display: block; height: 8px; width: calc(var(--v, 0) * 100%); background: #c84; }
  table td { padding: 2px 8px; background: #234; }
`;
document.head.appendChild(style);

const canvas = document.createElement('canvas');
document.body.appendChild(canvas);
const gl = canvas.getContext('webgl2');

const hud = document.createElement('div');
hud.className = 'hud';
document.body.appendChild(hud);

const counter = document.createElement('div');
counter.textContent = 'frame 0';
hud.appendChild(counter);
const counterText = counter.firstChild;

const list = document.createElement('div');
list.className = 'row';
hud.appendChild(list);
const items = [];
for (let i = 0; i < 6; i++) {
  const item = document.createElement('span');
  item.textContent = `item ${i}`;
  item.dataset.key = String(i);
  list.appendChild(item);
  items.push(item);
}

const second = document.createElement('div');
second.className = 'row';
hud.appendChild(second);

const meter = document.createElement('div');
meter.className = 'meter';
meter.innerHTML = '<i></i>';
hud.appendChild(meter);

const panel = document.createElement('div');
panel.innerHTML = '<p>panel <b>bold</b> <em>em</em></p>';
hud.appendChild(panel);

const table = document.createElement('table');
table.innerHTML = '<tbody><tr><td>a</td><td>b</td></tr></tbody>';
hud.appendChild(table);

const svgHolder = document.createElement('div');
svgHolder.innerHTML = '<svg width="40" height="20" viewBox="0 0 40 20"><rect width="10" height="20" fill="red"/></svg>';
hud.appendChild(svgHolder);

const graph = document.createElement('canvas');
graph.width = 80;
graph.height = 24;
hud.appendChild(graph);
const graphContext = graph.getContext('2d');

const late = document.createElement('canvas');
late.width = 40;
late.height = 12;
hud.appendChild(late);

let frame = 0, toast = null;
const loop = () => {
  requestAnimationFrame(loop);
  frame++;
  gl.clearColor(0.1, 0.2, 0.4, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  // every frame: a text node's data, a custom property, a canvas drawn
  counterText.data = `frame ${frame}`;
  meter.style.setProperty('--v', ((frame % 100) / 100).toFixed(2));
  graphContext.fillStyle = `hsl(${frame % 360}, 60%, 50%)`;
  graphContext.fillRect(frame % 80, 0, 1, 24);
  // the same values set again: nothing changes
  hud.style.width = '520px';
  counter.className = 'counter';
  switch (frame % 40) {
    case 1: items[frame % 6].classList.toggle('on'); break;
    case 3: items[(frame + 1) % 6].setAttribute('data-state', frame % 80 < 40 ? 'open' : 'closed'); break;
    case 5: items[(frame + 2) % 6].dataset.state = 'open'; break;
    case 7: list.insertBefore(list.lastChild, list.firstChild); break;
    case 9: second.appendChild(list.children[1]); break;
    case 11: if (second.firstChild) list.appendChild(second.firstChild); break;
    case 13: panel.innerHTML = `<p>panel ${frame} <b>bold</b></p>`; break;
    case 15: panel.querySelector('b').style.color = frame % 80 < 40 ? 'gold' : ''; break;
    case 17: panel.firstChild.style = `opacity: ${frame % 80 < 40 ? 0.5 : 1}`; break;
    case 19: panel.style.cssText = frame % 80 < 40 ? 'border-left: 4px solid red; padding-left: 4px' : ''; break;
    case 21: items[3].id = frame % 80 < 40 ? 'third' : ''; break;
    case 23: items[4].hidden = frame % 80 < 40; break;
    case 25: table.querySelector('td').textContent = `cell ${frame}`; break;
    case 27: svgHolder.querySelector('rect').setAttribute('width', String(10 + frame % 30)); break;
    case 29:
      if (toast) { toast.remove(); toast = null; } else {
        toast = document.createElement('div');
        toast.textContent = 'toast on the body';
        toast.style.position = 'fixed';
        toast.style.right = '16px';
        toast.style.bottom = '16px';
        document.body.appendChild(toast);
      }
      break;
    case 31: style.textContent += `\n.x${frame} { color: red; }`; break;
    case 33: document.documentElement.dataset.input = frame % 80 < 40 ? 'touch' : 'mouse'; break;
    case 35: if (!late._context) { const c = late.getContext('2d'); c.fillStyle = 'red'; c.fillRect(0, 0, 40, 12); } break;
    case 37: { const removed = list.removeChild(list.firstChild); list.appendChild(removed); break; }
    case 39: counter.insertAdjacentHTML('beforeend', ''); counter.style.removeProperty('color'); counter.style.color = frame % 80 < 40 ? 'gold' : ''; break;
  }
};
requestAnimationFrame(loop);
