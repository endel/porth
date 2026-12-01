// navigator.getGamepads(): SDL's pads in the standard mapping
import { startGamepads, readGamepads, gamepadId, gamepadRumble } from './native.js';
import { DOMEvent, windowHears } from './dom.js';

// platform/porth.h's layout
const SLOTS = 4, BUTTONS = 17, AXES = 4, FIELDS = 1 + BUTTONS + AXES;
const state = new Float64Array(SLOTS * FIELDS);
const pads = [ null, null, null, null ];

class GamepadHapticActuator {
  constructor(index) {
    this._index = index;
    this.type = 'dual-rumble';
    this.effects = [ 'dual-rumble', 'trigger-rumble' ];
  }
  playEffect(type, params = {}) {
    const duration = params.duration ?? 0;
    gamepadRumble(this._index, params.strongMagnitude ?? 0, params.weakMagnitude ?? 0, duration);
    return new Promise(resolve => setTimeout(() => resolve('complete'), duration));
  }
  reset() {
    gamepadRumble(this._index, 0, 0, 0);
    return Promise.resolve('complete');
  }
}

// live, as Firefox's are: a pad's object is updated each frame, not made anew for each getGamepads()
class Gamepad {
  constructor(index, id, device) {
    this._device = device;
    this.index = index;
    this.id = id;
    this.connected = true;
    this.mapping = 'standard';
    this.timestamp = performance.now();
    this.buttons = [];
    for (let i = 0; i < BUTTONS; i++) this.buttons.push({ pressed: false, touched: false, value: 0 });
    this.axes = [ 0, 0, 0, 0 ];
    this.vibrationActuator = new GamepadHapticActuator(index);
    this.hapticActuators = [];
  }
}
globalThis.Gamepad = Gamepad;

// SDL's gamepads start with the page's first interest in one, not with the program: a page shows it by asking for
// the pads or by listening for one to connect, which pollGamepads looks for
let started = false;
const start = () => {
  if (started) return;
  started = true;
  startGamepads();
};

export const getGamepads = () => {
  start();
  return pads;
};

const announce = (type, gamepad) => globalThis.dispatchEvent(new DOMEvent(type, { gamepad }));

/** Brings every pad up to date with the window's last pump, and reports the ones plugged in or out since. */
export const pollGamepads = () => {
  if (!started) {
    if (!windowHears('gamepadconnected')) return;
    start();
  }
  readGamepads(state);
  for (let slot = 0; slot < SLOTS; slot++) {
    const at = slot * FIELDS, device = state[at];
    let pad = pads[slot];
    // another device in the slot is one pad gone and one arrived
    if (pad !== null && pad._device !== device) {
      pads[slot] = null;
      pad.connected = false;
      announce('gamepaddisconnected', pad);
      pad = null;
    }
    if (device === 0) continue;
    const plugged = pad === null;
    if (plugged) pad = pads[slot] = new Gamepad(slot, gamepadId(slot), device);
    let changed = false;
    for (let i = 0; i < BUTTONS; i++) {
      const value = state[at + 1 + i], button = pad.buttons[i];
      if (button.value === value) continue;
      button.value = value;
      button.touched = value > 0;
      // a trigger resting on its spring isn't a press
      button.pressed = value > 0.1;
      changed = true;
    }
    for (let i = 0; i < AXES; i++) {
      const value = state[at + 1 + BUTTONS + i];
      if (pad.axes[i] === value) continue;
      pad.axes[i] = value;
      changed = true;
    }
    if (changed) pad.timestamp = performance.now();
    if (plugged) announce('gamepadconnected', pad);
  }
};
