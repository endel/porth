// Form controls pressed, typed into and scrolled: lil-gui's controllers (crashcat's debug panel is one) at the top
// right, the same controls as plain HTML at the top left, and two scrolled lists of checkboxes under them. Each change
// is logged as `ui: <name> <value>`. A run with no one at the keyboard, in a 1280x800 window:
//
//   PORTH_HIDDEN=1 PORTH_DUMP=out.ppm PORTH_DUMP_AT=120 PORTH_INPUT="30 move 42 41; 31 press 0; 32 release 0;
//     40 move 68 99; 41 press 0; 42 release 0; 45 move 80 186; 46 press 0; 47 release 0;
//     60 move 1138 64; 61 press 0; 62 release 0; 70 move 1150 88; 71 press 0; 72 release 0;
//     75 move 1170 134; 76 press 0; 77 release 0; 80 move 100 360; 81 wheel 0 -30; 90 move 30 410; 91 press 0;
//     92 release 0" ./controls
//
// logs c1 checked, the select's Zed picked from its list, lil-gui's Flag and Mode set, and the list's last row checked
import { GUI } from 'lil-gui';

const state = { flag: false, mode: 1, size: 0.5, count: 3, label: 'abc', clicks: 0 };
const log = (name, value) => console.log(`ui: ${name} ${JSON.stringify(value)}`);

const gui = new GUI({ title: 'Panel' });
const a = gui.addFolder('A');
a.add(state, 'flag').name('Flag').onChange(v => log('flag', v));
a.add(state, 'mode', { One: 1, Two: 2, Three: 3 }).name('Mode').onChange(v => log('mode', v));
a.add(state, 'size', 0.1, 2.0).name('Size').onChange(v => log('size', v));
a.add(state, 'count').name('Count').onChange(v => log('count', v));
a.add(state, 'label').name('Label').onChange(v => log('label', v));
a.add({ press: () => log('press', ++state.clicks) }, 'press').name('Press');
const b = gui.addFolder('B');
b.add(state, 'flag').name('Flag again').listen();
b.onOpenClose(f => log('folder B', f._closed ? 'closed' : 'open'));

// the same controls as plain HTML, at the top left
const form = document.createElement('form');
form.style.cssText = 'position:absolute;left:20px;top:20px;padding:12px;background:#eee;color:#111;font:14px sans-serif;width:260px';
form.innerHTML = `
  <label id="wrap"><input type="checkbox" id="c1"> Wrapped checkbox</label><br>
  <input type="checkbox" id="c2" checked> <label for="c2" id="for">Label for c2</label><br>
  <label><input type="radio" name="r" value="a" checked> A</label>
  <label><input type="radio" name="r" value="b"> B</label>
  <label><input type="radio" name="r" value="c" id="rc"> C</label><br>
  <select id="s">
    <option value="x">Ex</option>
    <option value="y" selected>Why</option>
    <optgroup label="More"><option value="z">Zed</option><option value="q" disabled>Queue</option></optgroup>
  </select>
  <button id="go">Submit</button>`;
document.body.appendChild(form);
for (const input of form.querySelectorAll('input')) input.addEventListener('change', () => log(`change ${input.id || input.value}`, input.checked));
const select = form.querySelector('#s');
select.addEventListener('change', () => log('select', `${select.value} ${select.selectedIndex}`));
form.addEventListener('submit', e => { e.preventDefault(); log('submit', [ ...form.querySelectorAll('input') ].map(x => x.checked ? 1 : 0).join('')); });
const named = x => x ? `${x.localName}${x.id ? '#' + x.id : ''}${x.parentNode?.parentNode?.querySelector?.('.name')?.textContent ? ' ' + x.parentNode.parentNode.querySelector('.name').textContent : ''}` : 'none';
document.addEventListener('focusin', e => log('focus', named(e.target)));
document.addEventListener('focusout', e => log('blur', named(e.target)));
document.addEventListener('transitionend', e => log('transitionend', `${e.propertyName} ${e.target.parentNode.querySelector('.title')?.textContent}`));
// P: each folder's state, which a missed transitionend leaves at a fixed height
addEventListener('keydown', e => { if (e.code === 'KeyP') for (const f of [ a, b ]) log(`folder ${f._title}`, `${f._closed ? 'closed' : 'open'} class=${f.domElement.className} height=${f.$children.style.height || 'auto'} box=${f.$children.clientHeight}`); });
log('start', `${select.value} ${select.selectedIndex} ${select.options.length} ${form.querySelector('#c2').checked}`);

// scrolled boxes of checkboxes, a block one and a flex item as lil-gui's root list is: rows scrolled into view are pressed
for (const [ id, left, flex ] of [ [ 'list', 20, false ], [ 'flexlist', 240, true ] ]) {
  const outer = document.createElement('div');
  outer.style.cssText = `position:absolute;left:${left}px;top:300px;width:200px;height:120px;background:#ddd;font:14px sans-serif;color:#111${flex ? ';display:flex;flex-direction:column' : ''}`;
  const list = document.createElement('div');
  list.id = id;
  list.style.cssText = flex ? 'overflow-y:auto;flex:1 1 auto;min-height:0' : 'overflow-y:auto;height:120px';
  list.innerHTML = Array.from({ length: 12 }, (_, i) => `<label style="display:block;height:20px"><input type="checkbox" id="${id}${i}"> row ${i}</label>`).join('');
  outer.appendChild(list);
  document.body.appendChild(outer);
  list.addEventListener('change', e => log(`change ${e.target.id} at scroll ${list.scrollTop}`, e.target.checked));
}

const canvas = document.createElement('canvas');
canvas.width = 640;
canvas.height = 400;
document.body.prepend(canvas);
const gl = canvas.getContext('webgl2');
const frame = () => {
  gl.clearColor(0.2, 0.2, 0.3, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  requestAnimationFrame(frame);
};
requestAnimationFrame(frame);
