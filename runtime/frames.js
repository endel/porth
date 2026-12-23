// the frame loop: window events become DOM events, then requestAnimationFrame callbacks run and the frame is shown
import {
  arenaBase, threadTime, drawCount, glBackdrop, canvasBox, openWindow, openPageWindow, closePageWindow, canvasSize, pump, windowSize, onScreen, maxFps, present, setVsync, dumpFrame, eventCount, readEvent, eventChars, eventCode, isFullscreen, setFullscreen, setCursor, hasFocus, setTextInput,
} from './native.js';
import { DOMEvent, document, contextFactories, pointerCapture, lockPointer, windowFullscreen, HTMLInputElement, HTMLSelectElement, focus, submitForm, setPixelRatio } from './dom.js';
import { WebGL2RenderingContext } from './webgl2.js';
import { pollNetwork } from './net.js';
import { pollAudio } from './audio.js';
import { pollGamepads } from './gamepads.js';
import { saveStorage } from './storage.js';
import { stats } from './stats.js';
import { overlayFrame, overlayTarget, overlayCursor, popup, openPopup, closePopup, popupRow, popupPick } from './overlay.js';
import { touch, ATTRS } from './dom-changes.js';

let surface = null; // the canvas drawing into the window
let shownDraws = 0; // the draw count when the window was last presented
let running = false, yielded = false;
let frameQueue = [], nextFrameHandle = 1, presented = 0;
let frameInterval = 1000 / 60, frameDue = 0;
const cancelledFrames = new Set();
const uncaught = !!process.env.PORTH_UNCAUGHT;
// reported, and the program goes on: a browser doesn't close the tab over a promise nobody caught
if (!uncaught) process.on('unhandledRejection', reason => console.error('Uncaught (in promise)', reason));

// PORTH_MAX_FPS=30 caps frames below the display's rate; PORTH_MAX_FPS=0 lifts the cap, to measure headroom
// PORTH_BENCH=1200 measures that many frames and exits: no cap, and the page's clock steps 1/60 s a frame
// whatever the frame took, so two runs of a page that moves by its clock draw the same frames
const benchFrames = Number(process.env.PORTH_BENCH ?? 0), benchWarmup = Number(process.env.PORTH_BENCH_WARMUP ?? 180);
// PORTH_BENCH_AFTER=<selector>: the warm-up counted from the first frame the selector matches (a game's HUD shown once it
// is in play), as scripts/bench-url.mjs --after counts it in a browser: the two load in different numbers of frames
const benchAfter = process.env.PORTH_BENCH_AFTER ?? '';
// PORTH_BENCH_EPOCH=<ms>: Date.now() stays there, as scripts/bench-url.mjs --epoch keeps it in a browser: a game whose
// world runs from the wall clock (its weather, its season) then plays the same on both sides, whenever each runs
if (benchFrames > 0 && process.env.PORTH_BENCH_EPOCH) {
  const epoch = Number(process.env.PORTH_BENCH_EPOCH);
  Date.now = () => epoch;
}
let benchSeen = 0, benchCounting = benchAfter === '';
// PORTH_BENCH_PACED=1: at the display's rate, as a page runs. Without it a page faster than the GPU waits for it inside
// its own calls, and that wait counts as script
const fpsCap = benchFrames > 0 && !process.env.PORTH_BENCH_PACED ? '0' : process.env.PORTH_MAX_FPS;
const displayInterval = () => fpsCap === undefined ? 1000 / maxFps() : Number(fpsCap) > 0 ? 1000 / Number(fpsCap) : 0;
// the real clock, for what frames cost, once the page's has been replaced
const wallClock = performance.now.bind(performance);
const benchScript = [], benchWhole = [], benchCpu = [];
// real time until the first frame: loading waits on the clock. PORTH_BENCH_START=<ms>: the clock's value at the first
// frame, so two runs of a page that draws by it match exactly (from the wall clock otherwise)
let benchClock = 0;
const benchStart = Number(process.env.PORTH_BENCH_START ?? 0);
if (benchFrames > 0) performance.now = () => benchClock > 0 ? benchClock : wallClock();
const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
const benchLine = (name, samples) => {
  const sorted = samples.slice().sort((a, b) => a - b);
  let sum = 0;
  for (const x of sorted) sum += x;
  return `${name} mean ${(sum / sorted.length).toFixed(2)} ms, median ${percentile(sorted, 0.5).toFixed(2)}, p95 ${percentile(sorted, 0.95).toFixed(2)}, p99 ${percentile(sorted, 0.99).toFixed(2)}, worst ${sorted[sorted.length - 1].toFixed(2)}`;
};
let seenShaders = 0, seenUploads = 0, seenCanvas = 0, seenWait = 0;
let statFrames = 0, statWork = 0, statSince = 0, statWorst = 0, statGap = 0, statLast = 0, statPresent = 0;

// PORTH_DUMP=out.ppm PORTH_DUMP_AT=120 saves that frame and exits, for checks without a person watching
const dumpPath = process.env.PORTH_DUMP, dumpAt = Number(process.env.PORTH_DUMP_AT ?? 120);
// PORTH_ALWAYS_RENDER=1 keeps frames coming while the window is hidden (dump runs do too)
// PORTH_DUMP_EVERY=60 PORTH_DUMP_COUNT=10 saves a strip of frames from PORTH_DUMP_AT on, without exiting
const dumpEvery = Number(process.env.PORTH_DUMP_EVERY ?? 0), dumpCount = Number(process.env.PORTH_DUMP_COUNT ?? 10);
const alwaysRender = !!dumpPath || benchFrames > 0 || !!process.env.PORTH_ALWAYS_RENDER;

// PORTH_DEBUG=1 traces the window and loop to stderr
const debug = process.env.PORTH_DEBUG ? message => console.error(`porth: ${message}`) : () => {};

debug(`heap arena at 0x${arenaBase().toString(16)}`);

// every way out but a crash: the page hears it is going, and what it saved is on disk first
const quit = () => {
  globalThis.dispatchEvent(new DOMEvent('beforeunload', { cancelable: true }));
  globalThis.dispatchEvent(new DOMEvent('pagehide'));
  saveStorage();
  process.exit(0);
};

const start = () => {
  if (running) return;
  running = true;
  setTimeout(tick, 0);
};

// a layer with frames of its own: runtime/xr.js sets `xr`, called once a tick, true while a headset paces the loop
export const frameHooks = { xr: null, mirror: null };
export const wakeLoop = start;

globalThis.requestAnimationFrame = callback => {
  const handle = nextFrameHandle++;
  frameQueue.push([ handle, callback ]);
  start();
  return handle;
};
globalThis.cancelAnimationFrame = handle => {
  cancelledFrames.add(handle);
};

// every webgl canvas draws through the window's one context; the one on the page is the window's surface
// (libraries probe for webgl with throwaway canvases before making theirs)
const glCanvases = [];
const pickSurface = () => {
  const shown = glCanvases.find(x => document.contains(x)) ?? glCanvases[glCanvases.length - 1];
  if (shown === surface) return;
  // the overlay writes the window's canvas as a hole, another as its pixels
  if (surface !== null) {
    surface._surface = false;
    touch(surface, ATTRS, 'surface');
  }
  surface = shown;
  surface._surface = true;
  touch(surface, ATTRS, 'surface');
};

// the first canvas to ask for a context opens the window, with the graphics API it asked for: `open` is
// native.js's openWindow for GLES, runtime/webgpu.js's for WebGPU. A window draws with one API for its whole life
let windowApi = null;
export const windowDrawsWith = () => windowApi;
export const showCanvas = (canvas, api, open) => {
  if (windowApi === PAGE && api !== PAGE) {
    debug(`the page's window closed for a ${api} one`);
    closePageWindow();
    surface._surface = false;
    surface = null;
    windowApi = null;
    glCanvases.length = 0;
    // PORTH_DUMP_AT counts the canvas's frames
    presented = 0;
  }
  if (surface === null) {
    debug(`opening a ${innerWidth}x${innerHeight} ${api} window`);
    if (!open(document.title || 'porffor', innerWidth, innerHeight)) {
      debug(`no ${api} context`);
      return false;
    }
    windowApi = api;
    glCanvases.push(canvas);
    pickSurface();
    syncWindowSize();
    syncCanvasSize();
    frameInterval = displayInterval();
    // an uncapped run measures the work, not the display
    if (frameInterval === 0) setVsync(false);
    start();
    return true;
  }
  if (windowApi !== api) {
    debug(`a ${api} context was asked for, but the window draws with ${windowApi}`);
    return false;
  }
  glCanvases.push(canvas);
  pickSurface();
  return true;
};

// a page with no canvas that waits on its reader (a Play button, a DOM-only game) is shown all the same, as a tab
// shows it: when the program would end with no window, one opens with the page alone in it, drawn without a graphics
// API. A canvas that asks for one later closes it and opens its own
const PAGE = 'page';
// the window's canvas where the page lays it out: its buffer is drawn in that box, the page's background around it
let boxed = '';
const box = [ 0, 0, 1, 1 ];
/** The window's canvas's box in the page, as fractions of the window: null when it fills the window. */
export const surfaceBox = () => boxed === '' || boxed === '0 0 1 1' ? null : box;
const syncBox = () => {
  // runtime/webgpu.js: canvases that are not the window's, read back for the page to show
  if (frameHooks.mirror !== null) frameHooks.mirror();
  if (windowApi !== 'webgl' && windowApi !== 'webgpu') return;
  let x = 0, y = 0, w = 1, h = 1;
  if (document.contains(surface)) {
    const r = surface.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      x = r.left / innerWidth;
      y = r.top / innerHeight;
      w = r.width / innerWidth;
      h = r.height / innerHeight;
    }
  }
  // within half a pixel of the window's edges, it fills it
  const ex = 0.5 / innerWidth, ey = 0.5 / innerHeight;
  if (Math.abs(x) < ex && Math.abs(y) < ey && Math.abs(x + w - 1) < ex && Math.abs(y + h - 1) < ey) {
    x = y = 0;
    w = h = 1;
  }
  const key = `${x} ${y} ${w} ${h}`;
  if (key === boxed) return;
  boxed = key;
  box[0] = x;
  box[1] = y;
  box[2] = w;
  box[3] = h;
  if (windowApi === 'webgl') canvasBox(x, y, w, h);
};

let framesAlone = 0;
process.on('beforeExit', openPage);
function openPage() {
  if (surface !== null) return;
  // something to see: an element, or text that is more than the markup's whitespace
  const body = document.body;
  if (!(body.children.length > 0 || body.textContent.trim() !== '')) return;
  // a canvas outside the document stands for the window's: the loop presents what the page changed
  const shown = document.createElement('canvas');
  if (!showCanvas(shown, PAGE, openPageWindow)) return;
  debug('no canvas, the page shown alone');
}

contextFactories.webgl2 = (canvas, attributes) => {
  const antialias = attributes.antialias !== false;
  if (!showCanvas(canvas, 'webgl', (title, width, height) => openWindow(title, width, height, antialias))) return null;
  return new WebGL2RenderingContext(canvas, attributes);
};

// the window's canvas at another size than the window is scaled to fill it, as CSS would
const syncCanvasSize = () => {
  if (windowApi === 'webgl' && surface !== null) canvasSize(surface.width, surface.height);
};

const syncWindowSize = () => {
  const size = windowSize();
  globalThis.innerWidth = size.width;
  globalThis.outerWidth = size.width;
  globalThis.innerHeight = size.height;
  globalThis.outerHeight = size.height;
  setPixelRatio(size.scale);
};

// --- input

const namedKeys = new Set([
  'Enter', 'Tab', 'Backspace', 'Escape', 'Delete', 'Home', 'End', 'PageUp', 'PageDown',
  'ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12',
]);

const modifiers = (init, mods) => {
  init.shiftKey = (mods & 1) !== 0;
  init.ctrlKey = (mods & 2) !== 0;
  init.altKey = (mods & 4) !== 0;
  init.metaKey = (mods & 8) !== 0;
  return init;
};

let pointerX = 0, pointerY = 0, buttons = 0;
const buttonBit = button => button === 0 ? 1 : button === 1 ? 4 : button === 2 ? 2 : 1 << button;

// a locked or captured pointer goes where it was sent; otherwise to the page's element under it (runtime/overlay.js),
// and to the canvas where none takes it
const pointerTarget = (x = pointerX, y = pointerY) => document.pointerLockElement ?? pointerCapture.target ?? overlayTarget(x, y, DOMEvent) ?? surface ?? document.body;

// whether a listener cancelled the last mousedown dispatched (a select's list then stays shut)
let pointerPrevented = false;
const dispatchPointer = (types, x, y, button, mods, movementX = 0, movementY = 0) => {
  const target = pointerTarget(x, y);
  pointerPrevented = false;
  // PORTH_DEBUG names the element a button press went to
  if (button >= 0) debug(`  to <${target.localName ?? 'canvas'}${target.id ? '#' + target.id : ''}${target.className && typeof target.className === 'string' ? '.' + target.className.trim().split(/\s+/).join('.') : ''}>`);
  for (const type of types) {
    const init = modifiers({
      bubbles: true, cancelable: true, clientX: x, clientY: y, pageX: x, pageY: y, offsetX: x, offsetY: y,
      screenX: x, screenY: y, x, y, movementX, movementY, button, buttons,
      pointerId: 1, pointerType: 'mouse', isPrimary: true, pressure: buttons ? 0.5 : 0, width: 1, height: 1,
    }, mods);
    if (!target.dispatchEvent(new DOMEvent(type, init)) && type === 'mousedown') pointerPrevented = true;
  }
  pointerX = x;
  pointerY = y;
  return target;
};

// --- fields: a press focuses one (and takes focus from one pressed outside of), a slider follows the pointer while
// it is held, a select opens its list, and the keyboard's text is asked for while a field that takes it has focus

let sliding = null;
focus.changed = to => setTextInput(to instanceof HTMLInputElement && to._typed());

const controls = new Set([ 'input', 'select', 'textarea', 'button' ]);
const pressField = (target, x) => {
  let control = target;
  while (control !== null && !(control.nodeType === 1 && controls.has(control.localName))) control = control.parentNode;
  if (control === null || control.disabled) {
    const active = document.activeElement;
    if (active !== null && controls.has(active.localName)) active.blur();
    return;
  }
  control.focus();
  if (control instanceof HTMLSelectElement) {
    if (!pointerPrevented && !control._many()) openList(control);
    return;
  }
  if (control.type !== 'range' || control !== target) return;
  sliding = target;
  target._slide(x);
};

// --- a select's list (runtime/overlay.js draws it): while it is open it has the pointer and the keyboard, and the page
// hears neither, as with a browser's own. A press on the select opens it; a row released on is picked, by a click or
// by a drag from the select; a press outside shuts it

let listOpened = false;
const openList = select => {
  openPopup(select);
  listOpened = true;
};

// an option the user picked: the page hears input and change when it is another than shown
const pickOption = (select, at) => {
  const option = select._options()[at];
  if (!option || option.disabled) return;
  if (at !== select.selectedIndex) {
    select.selectedIndex = at;
    select.dispatchEvent(new DOMEvent('input', { bubbles: true }));
    select.dispatchEvent(new DOMEvent('change', { bubbles: true }));
  }
};

// the next option that can be picked, by in the list
const nextOption = (select, from, by) => {
  const options = select._options();
  for (let i = from + by; i >= 0 && i < options.length; i += by) if (!options[i].disabled) return i;
  return from;
};

// a pointer event while the list is open: type 1 a press, 2 a release, 3 a move
const listPointer = (type, x, y) => {
  const select = popup.select, row = popupRow(x, y);
  if (type === 3) {
    if (row !== -1) popupPick(row);
    return;
  }
  const opening = listOpened;
  listOpened = false;
  if (type === 1) {
    if (row === -1) closePopup();
    return;
  }
  if (row !== -1) {
    closePopup();
    pickOption(select, row);
  } else if (!opening) closePopup();
};

const listKey = code => {
  const select = popup.select;
  if (code === 'ArrowDown' || code === 'ArrowUp') popupPick(nextOption(select, popup.at, code === 'ArrowDown' ? 1 : -1));
  else if (code === 'Home' || code === 'End') popupPick(nextOption(select, code === 'Home' ? -1 : select._options().length, code === 'Home' ? 1 : -1));
  else if (code === 'Enter' || code === 'NumpadEnter' || code === 'Space') {
    const at = popup.at;
    closePopup();
    if (at !== -1) pickOption(select, at);
  } else if (code === 'Escape' || code === 'Tab') closePopup();
};

const releaseField = () => {
  if (sliding === null) return;
  sliding.dispatchEvent(new DOMEvent('change', { bubbles: true }));
  sliding = null;
};

// what a key does in the control with focus, once the page has heard the key and left it alone: Space clicks a button
// or a checkbox as it comes up, Enter clicks a button, the arrows move a select's option or open its list
const keyControl = (control, code, down) => {
  const name = control.localName;
  if (name === 'select') {
    if (!down || control.disabled || control._many()) return;
    if (code === 'ArrowDown' || code === 'ArrowUp') pickOption(control, nextOption(control, control.selectedIndex, code === 'ArrowDown' ? 1 : -1));
    else if (code === 'Space') openList(control);
    return;
  }
  const button = name === 'button' || (name === 'input' && [ 'button', 'submit', 'reset', 'checkbox', 'radio', 'image' ].includes(control.type));
  if (button) {
    if ((code === 'Space' && !down) || (code === 'Enter' && down && control.type !== 'checkbox' && control.type !== 'radio')) control.click();
    return;
  }
  if (down && control instanceof HTMLInputElement) keyField(control, code);
};

// what a key does in the field with focus
const keyField = (field, code) => {
  if (field.type === 'range') {
    const by = code === 'ArrowRight' || code === 'ArrowUp' ? 1 : code === 'ArrowLeft' || code === 'ArrowDown' ? -1 : 0;
    if (by !== 0 && field._step(by)) field.dispatchEvent(new DOMEvent('change', { bubbles: true }));
    return;
  }
  if (!field._typed()) return;
  if (code === 'Backspace') field._erase();
  else if (code === 'Enter' && field.localName === 'textarea') field._type('\n');
  else if (code === 'Enter' || code === 'NumpadEnter') submitForm(field.form, null);
};

// --- fingers: each a pointer of its own, a touch in the touch events, and for a tap the mouse events a page
// written for a mouse waits for

const touches = new Map();
let primaryTouch = -1;
const TAP_SLOP = 10;

// the wheel's and a finger's scrolling: the nearest element around target that scrolls and has that way left to go
const scrollUnder = (target, dx, dy) => {
  for (let node = target; node && node.nodeType === 1; node = node.parentNode) {
    if (!node._scrolls()) continue;
    const x = node.scrollLeft, y = node.scrollTop;
    node.scrollBy(dx, dy);
    if (node.scrollLeft !== x || node.scrollTop !== y) return;
  }
};

const touchList = target => [ ...touches.values() ].map(t => ({
  identifier: t.id, target, clientX: t.x, clientY: t.y, pageX: t.x, pageY: t.y, screenX: t.x, screenY: t.y,
  radiusX: 12, radiusY: 12, rotationAngle: 0, force: t.force,
}));

const dispatchTouch = (type, id, x, y, force, mods) => {
  const down = type === 7, up = type === 8, cancel = type === 10;
  // a select's list open: the finger lifted picks the row under it, or shuts it
  if (popup.select !== null) {
    if (up) listPointer(2, x, y);
    return;
  }
  let touch = touches.get(id);
  if (down) {
    if (touches.size === 0) primaryTouch = id;
    // the element under the finger as it came down keeps the touch, as in a browser
    touch = { id, x, y, startX: x, startY: y, moved: false, force, target: pointerCapture.target ?? overlayTarget(x, y, null) ?? surface ?? document.body };
    touches.set(id, touch);
  } else if (!touch) return;
  const target = pointerCapture.target ?? touch.target;
  const movementX = x - touch.x, movementY = y - touch.y;
  touch.x = x;
  touch.y = y;
  touch.force = force;
  if (Math.hypot(x - touch.startX, y - touch.startY) > TAP_SLOP) touch.moved = true;
  const primary = id === primaryTouch;
  const lifted = up || cancel;

  target.dispatchEvent(new DOMEvent(down ? 'pointerdown' : up ? 'pointerup' : cancel ? 'pointercancel' : 'pointermove', modifiers({
    bubbles: true, cancelable: true, clientX: x, clientY: y, pageX: x, pageY: y, offsetX: x, offsetY: y, screenX: x, screenY: y, x, y,
    movementX, movementY, button: down || up ? 0 : -1, buttons: lifted ? 0 : 1,
    pointerId: 2 + id, pointerType: 'touch', isPrimary: primary, pressure: lifted ? 0 : force || 0.5, width: 24, height: 24,
  }, mods)));

  const changed = touchList(target).filter(t => t.identifier === id);
  if (lifted) touches.delete(id);
  const all = touchList(target);
  const went = target.dispatchEvent(new DOMEvent(down ? 'touchstart' : up ? 'touchend' : cancel ? 'touchcancel' : 'touchmove', modifiers({
    bubbles: true, cancelable: true, touches: all, targetTouches: all, changedTouches: changed,
  }, mods)));
  // a finger dragged over something that scrolls drags it along
  if (went && primary && !down && !lifted && touch.moved) scrollUnder(touch.target, -movementX, -movementY);

  if (lifted && primary) primaryTouch = -1;
  if (up && primary && !touch.moved) {
    dispatchPointerAs([ 'mousemove' ], x, y, -1, 0, mods);
    dispatchPointerAs([ 'mousedown' ], x, y, 0, 1, mods);
    pressField(target, x);
    // (the tap is over: the list it opened waits for the next)
    listOpened = false;
    releaseField();
    dispatchPointerAs([ 'mouseup', 'click' ], x, y, 0, 0, mods);
  }
};

// mouse events with the buttons given, whatever the mouse itself holds
const dispatchPointerAs = (types, x, y, button, held, mods) => {
  const real = buttons;
  buttons = held;
  dispatchPointer(types, x, y, button, mods);
  buttons = real;
};

const event = new Float64Array(9);
const dispatchInput = () => {
  const count = eventCount();
  for (let i = 0; i < count; i++) {
    readEvent(i, event);
    // a locked pointer stays where it was locked
    const locked = document.pointerLockElement !== null;
    const type = event[0], button = event[1], x = locked ? pointerX : event[2], y = locked ? pointerY : event[3], mods = event[6];
    // buttons and keys are traced under PORTH_DEBUG; movement would drown them out
    if (type === 11) {
      const field = document.activeElement;
      if (field instanceof HTMLInputElement && field._typed()) field._type(eventChars(i));
      continue;
    }
    if (type >= 7) {
      if (type !== 9) debug(`input touch ${[ 'down', 'up', '', 'cancelled' ][type - 7]} ${button} at ${Math.round(event[2])},${Math.round(event[3])} (frame ${presented})`);
      dispatchTouch(type, button, event[2], event[3], event[7], mods);
      continue;
    }
    if (type !== 3 && type !== 6) debug(`input ${[ '', 'button down', 'button up', '', 'key down', 'key up' ][type]} ${type < 3 ? `${button} at ${Math.round(x)},${Math.round(y)}` : eventCode(i)} (frame ${presented})`);
    if (popup.select !== null) {
      if (type <= 3) {
        if (type === 1 || type === 2) buttons = type === 1 ? buttons | buttonBit(button) : buttons & ~buttonBit(button);
        if (type === 3 || button === 0) listPointer(type, x, y);
        pointerX = x;
        pointerY = y;
      } else if (type === 4) listKey(eventCode(i));
      continue;
    }
    if (type === 1) {
      buttons |= buttonBit(button);
      const target = dispatchPointer(button === 2 ? [ 'pointerdown', 'mousedown', 'contextmenu' ] : [ 'pointerdown', 'mousedown' ], x, y, button, mods);
      if (button === 0 && !locked) pressField(target, x);
    } else if (type === 2) {
      buttons &= ~buttonBit(button);
      if (button === 0) releaseField();
      dispatchPointer(button === 0 ? [ 'pointerup', 'mouseup', 'click' ] : [ 'pointerup', 'mouseup' ], x, y, button, mods);
    } else if (type === 3) {
      if (sliding !== null) sliding._slide(x);
      dispatchPointer([ 'pointermove', 'mousemove' ], x, y, -1, mods, event[7], event[8]);
    } else if (type === 6) {
      const under = pointerTarget();
      const went = under.dispatchEvent(new DOMEvent('wheel', modifiers({
        bubbles: true, cancelable: true, clientX: x, clientY: y, pageX: x, pageY: y, offsetX: x, offsetY: y,
        deltaX: event[7], deltaY: event[8], deltaZ: 0, deltaMode: 0, buttons,
      }, mods)));
      if (went) scrollUnder(under, event[7], event[8]);
    } else if (type === 4 || type === 5) {
      const code = eventCode(i), chars = eventChars(i);
      // Escape frees a locked pointer and the page never sees the key, as in a browser
      if (type === 4 && code === 'Escape' && locked) {
        lockPointer(null);
        continue;
      }
      // a browser's key for it, and the page still sees the key
      if (type === 4 && code === 'F11' && event[5] === 0) setFullscreen(!isFullscreen());
      const key = namedKeys.has(code) ? code : code === 'Space' ? ' ' : (mods & 1) !== 0 ? chars.toUpperCase() : chars;
      const target = document.activeElement ?? document.body;
      const left = target.dispatchEvent(new DOMEvent(type === 4 ? 'keydown' : 'keyup', modifiers({
        bubbles: true, cancelable: true, code, key: key || 'Unidentified', repeat: event[5] !== 0, location: 0, isComposing: false,
      }, mods)));
      if (left && target !== document.body && target.nodeType === 1) keyControl(target, code, type === 4);
    }
  }
};

// --- the cursor

// nothing lays out, so no element is under the pointer: the window's canvas stands for whatever is
let cursorStyle = '';
const syncCursor = () => {
  // the page's element under the pointer, else, inherited as in CSS, the canvas's own or its nearest ancestor's
  let style = document.pointerLockElement ? '' : overlayCursor();
  for (let node = surface; node && !style; node = node.parentNode) style = node.style?.cursor;
  // a canvas not on the page still shows in the window
  style = style || document.body.style.cursor || document.documentElement.style.cursor || '';
  if (style === cursorStyle) return;
  cursorStyle = style;
  // `url(hand.png) 4 4, pointer`: images aren't loaded, the keyword they fall back to is shown
  const keyword = style.split(',').pop().trim().toLowerCase();
  debug(`cursor ${keyword || 'auto'}`);
  setCursor(keyword);
};

// --- the loop

const tick = () => {
  let visible = true;
  if (surface !== null) {
    pickSurface();
    const status = pump();
    // closing the window ends the program, like closing a browser tab
    if (status === 0) {
      debug('window closed');
      quit();
    }
    if (status === 2) {
      closePopup();
      syncWindowSize();
      frameInterval = displayInterval();
    }
    // before resize: a listener of that may ask which element is fullscreen
    const fullscreen = isFullscreen();
    if (fullscreen !== (document.fullscreenElement !== null)) windowFullscreen(fullscreen);
    if (status === 2) globalThis.dispatchEvent(new DOMEvent('resize'));
    syncCanvasSize();
    dispatchInput();
    pollGamepads();
    syncCursor();
    const focused = hasFocus();
    if (focused !== document._focused) {
      debug(focused ? 'window focused' : 'window lost focus');
      document._focused = focused;
      // as a browser frees it, and shuts a select's list, when its window stops being the front one
      if (!focused) {
        lockPointer(null);
        closePopup();
      }
      globalThis.dispatchEvent(new DOMEvent(focused ? 'focus' : 'blur'));
    }
    visible = alwaysRender || onScreen();
    if (visible === document.hidden) {
      debug(visible ? 'window visible, frames resume' : 'window hidden, frames paused');
      document.hidden = !visible;
      document.visibilityState = visible ? 'visible' : 'hidden';
      document.dispatchEvent(new DOMEvent('visibilitychange'));
      // a phone may never bring a hidden app back
      if (!visible) saveStorage();
    }
  }

  // a headset's session has its frames whatever the window shows, and at its own rate
  const immersive = frameHooks.xr !== null && frameHooks.xr();

  // a hidden window gets no frames, like a background tab
  if (frameQueue.length === 0 || !visible) {
    if (surface === null && frameQueue.length === 0) {
      debug('no window and no frames queued, loop idle');
      running = false;
      return;
    }
    // drawing done outside a frame callback (a page that renders on change, from a listener or a load) is shown too
    if (surface !== null && visible) {
      syncBox();
      const at = wallClock(), changed = overlayFrame();
      stats.overlay += wallClock() - at;
      const draws = drawCount();
      if (dumpPath && dumpEvery === 0) {
        // no swap while waiting to dump: the drawing stays in the back buffer
        if (++presented === dumpAt) {
          dumpFrame(dumpPath);
          quit();
        }
      } else if (draws !== shownDraws || changed) {
        presented++;
        present();
      }
      shownDraws = draws;
    }
    if (immersive) setImmediate(tick);
      else setTimeout(tick, frameQueue.length === 0 ? 8 : 100);
    return;
  }

  // frames with no window for a second: a page animating its elements alone (SVG, CSS, a loading screen)
  if (surface === null && ++framesAlone === 60) openPage();

  // what the sockets brought is delivered first, each event in its own task, then this runs again
  if (!yielded && pollNetwork() > 0) {
    yielded = true;
    setImmediate(tick);
    return;
  }
  yielded = false;
  pollAudio();
  if (benchFrames > 0) benchClock = benchClock > 0 ? benchClock + 1000 / 60 : benchStart > 0 ? benchStart : wallClock();
  const queue = frameQueue, now = performance.now(), began = wallClock(), beganCpu = benchFrames > 0 ? threadTime() : 0;
  frameQueue = [];
  for (const [ handle, callback ] of queue) {
    if (cancelledFrames.delete(handle)) continue;
    // PORTH_UNCAUGHT=1 lets an error leave the callback uncaught: the runtime then stops where it was thrown,
    // which is where a debugger's backtrace is the page's call chain
    if (uncaught) callback(now);
    else {
      // reported, and the loop goes on: a browser doesn't close the tab over a frame callback's error
      try {
        callback(now);
      } catch (err) {
        console.error('Uncaught (in an animation frame)', err);
      }
    }
  }

  // PORTH_DEBUG: frames shown and time spent in the page's callbacks, every two seconds
  // a callback that asked for the window's texture may have slept until the display had one free
  const worked = wallClock() - began - (stats.wait - seenWait);
  // the same span in the page's thread's CPU time: what the frame cost it whatever else ran on the machine
  const workedCpu = benchFrames > 0 ? threadTime() - beganCpu : 0;
  seenWait = stats.wait;
  statFrames++;
  statWork += worked;
  if (worked > statWorst) statWorst = worked;
  // a frame that missed two display intervals says what it spent its time on
  if (worked > 2 * Math.max(frameInterval, 8) && presented > 1) {
    debug(`long frame ${presented}: ${worked.toFixed(1)} ms (shaders ${(stats.shaders - seenShaders).toFixed(1)}, texture uploads ${(stats.uploads - seenUploads).toFixed(1)}, 2d canvas ${(stats.canvas - seenCanvas).toFixed(1)})`);
  }
  seenShaders = stats.shaders;
  seenUploads = stats.uploads;
  seenCanvas = stats.canvas;
  if (statLast > 0 && now - statLast > statGap) statGap = now - statLast;
  statLast = now;
  if (now - statSince >= 2000) {
    debug(`${(statFrames * 1000 / (now - statSince)).toFixed(1)} fps, script ${(statWork / statFrames).toFixed(2)} ms per frame (worst ${statWorst.toFixed(1)}), longest gap between frames ${statGap.toFixed(1)} ms, present ${(statPresent / statFrames).toFixed(2)} ms; shaders ${stats.shaders.toFixed(0)} ms, texture uploads ${stats.uploads.toFixed(0)} ms, 2d canvas ${stats.canvas.toFixed(0)} ms${stats.overlay > 0 ? `; page elements ${(stats.overlay / statFrames).toFixed(2)} ms per frame` : ''}${stats.workerTasks > 0 ? `; workers ${stats.workers.toFixed(0)} ms in ${stats.workerTasks} tasks (longest ${stats.workerWorst.toFixed(1)})` : ''}`);
    stats.shaders = 0;
    stats.uploads = 0;
    stats.canvas = 0;
    stats.workers = 0;
    stats.overlay = 0;
    stats.workerTasks = 0;
    stats.workerWorst = 0;
    seenShaders = 0;
    seenUploads = 0;
    seenCanvas = 0;
    statWorst = 0;
    statGap = 0;
    statFrames = 0;
    statWork = 0;
    statPresent = 0;
    statSince = now;
  }

  if (surface !== null) {
    const overlayAt = wallClock();
    // a WebGL canvas with alpha, premultiplied (a context's default), shows the page behind it
    const gl = windowApi === 'webgl' ? surface._context?._attributes : null;
    glBackdrop(gl != null && gl.alpha !== false && gl.premultipliedAlpha !== false);
    syncBox();
    overlayFrame();
    stats.overlay += wallClock() - overlayAt;
    presented++;
    if (presented === 1) debug(`first frame after ${Math.round(now)}ms`);
    if (dumpPath && dumpEvery > 0) {
      // a strip of frames: out-00.ppm, out-01.ppm, ... and the program runs on
      const taken = (presented - dumpAt) / dumpEvery;
      if (taken >= 0 && taken < dumpCount && Number.isInteger(taken)) dumpFrame(dumpPath.replace(/(\.[a-z]+)?$/, `-${String(taken).padStart(2, '0')}$1`));
    } else if (dumpPath && presented === dumpAt) {
      dumpFrame(dumpPath);
      quit();
    }
    const swapAt = wallClock();
    present();
    statPresent += wallClock() - swapAt;
    shownDraws = drawCount();
    if (benchFrames > 0 && !benchCounting && document.querySelector(benchAfter) !== null) {
      benchCounting = true;
      // how long the page took to get there from the program's start (scripts/bench-url.mjs prints the browser's)
      console.error(`porth: bench counting from ${(wallClock() / 1000).toFixed(1)} s`);
    }
    if (benchCounting) benchSeen++;
    if (benchFrames > 0 && benchSeen > benchWarmup) {
      benchScript.push(worked);
      benchCpu.push(workedCpu);
      benchWhole.push(wallClock() - began);
      if (benchScript.length === benchFrames) {
        console.error(`porth: bench ${benchFrames} frames after ${benchWarmup}: ${benchLine('script', benchScript)}`);
        console.error(`porth: bench ${benchLine('script and present', benchWhole)}`);
        console.error(`porth: bench ${benchLine('script cpu', benchCpu)}`);
        // the frames as they went, 600 at a time: a game's scene changes as it plays, and two runs compare moment by moment
        let timeline = '';
        for (let i = 0; i + 600 <= benchWhole.length; i += 600) {
          let script = 0, whole = 0;
          for (let k = i; k < i + 600; k++) {
            script += benchScript[k];
            whole += benchWhole[k];
          }
          timeline += ` ${(whole / 600).toFixed(1)}(${(script / 600).toFixed(1)})`;
        }
        console.error(`porth: bench every 600 frames, ms a frame (script):${timeline}`);
        quit();
      }
    }
  }

  // the swap only waits for vsync while the window is visible; whenever the frame came in under the display's interval, the timer makes up the rest
  // Frames are due an interval apart counted from when the last was due, not from when it ran: a timer that wakes a
  // little late would otherwise push back every frame after it. One that fell a whole interval behind starts the count again
  const after = performance.now();
  frameDue = frameDue + frameInterval > after - frameInterval ? frameDue + frameInterval : after;
  if (!immersive && frameDue - after > 1) setTimeout(tick, frameDue - after);
    else setImmediate(tick);
};

// webgl 1 pages get the webgl2 context: its api is a superset but for extensions that became core
contextFactories.webgl = contextFactories.webgl2;
contextFactories['experimental-webgl'] = contextFactories.webgl2;
