// localStorage, kept in a file in the system's per-app data directory, and sessionStorage, kept for the run
import { dataPath, readFile, writeFile } from './native.js';

class Storage {
  // load: the items to start from, asked for on first use; changed: called after each change to them
  constructor(load, changed) {
    this._load = load;
    this._changed = changed;
    this._map = null;
    this._keys = null;
  }
  _items() {
    if (this._map === null) this._map = this._load();
    return this._map;
  }
  // the key set changed: key(n) lists it again
  _rekeyed() {
    this._keys = null;
    this._changed();
  }
  get length() { return this._items().size; }
  key(at) {
    if (this._keys === null) this._keys = [ ...this._items().keys() ];
    return this._keys[at] ?? null;
  }
  getItem(key) { return this._items().get(String(key)) ?? null; }
  setItem(key, value) {
    const items = this._items();
    key = String(key);
    value = String(value);
    const old = items.get(key);
    if (old === value) return;
    items.set(key, value);
    if (old === undefined) this._rekeyed();
      else this._changed();
  }
  removeItem(key) { if (this._items().delete(String(key))) this._rekeyed(); }
  clear() {
    if (this._items().size === 0) return;
    this._map.clear();
    this._rekeyed();
  }
}

// a page that saves every frame rewrites the file this often; leaving saves at once
const SAVE_DELAY = 1000;
let path = null, pending = null;

// read on first use: a program that never asks makes no directory for its data
const load = () => {
  const dir = dataPath();
  if (dir === '') return new Map();
  path = dir + 'localStorage.json';
  const bytes = readFile(path);
  if (bytes === null) return new Map();
  try {
    return new Map(JSON.parse(new TextDecoder().decode(bytes)));
  } catch (err) {
    console.error(`porth: ${path} is unreadable, starting empty`);
    return new Map();
  }
};

const changed = () => {
  if (path !== null && pending === null) pending = setTimeout(saveStorage, SAVE_DELAY);
};

/** Writes what localStorage has yet to: called where the program is about to stop. */
export const saveStorage = () => {
  if (pending === null) return;
  clearTimeout(pending);
  pending = null;
  if (!writeFile(path, new TextEncoder().encode(JSON.stringify([ ...localStorage._items() ])))) console.error(`porth: could not write ${path}`);
};

const localStorage = new Storage(load, changed);
globalThis.Storage = Storage;
globalThis.localStorage = localStorage;
globalThis.sessionStorage = new Storage(() => new Map(), () => {});
