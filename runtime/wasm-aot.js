// WebAssembly compiled ahead of time. bin/porth.js runs wasm2c (wabt) on every module the program can load (its
// assets', and what it imports as a URL) and builds the C into the executable; its generated module calls
// registerAot with what each module imports and exports. When the page compiles bytes that are one of them,
// runtime/wasm.js hands them here: an instance is compiled code, and a memory is an ArrayBuffer of the page's own,
// which the module and the page read and write in place (no copies, unlike the interpreter's mirror). Growing a
// memory gives it a new ArrayBuffer, the old one detached, as in a browser. i64 crosses as a number; tables do not
// cross. A trap is a WebAssembly.RuntimeError, and what an import throws comes out of the export it was called in.
import './native.js';

Porffor.c`
extern f64 (*porth_aot_import_hook)(void *instance, int import, int argc);
extern void *(*porth_aot_import_ref_hook)(void *instance, int import);
extern uint8_t *(*porth_aot_memory_hook)(void *memory, uint64_t bytes);
extern void (*porth_aot_memory_free_hook)(void *memory);
extern f64 porth_aot_args[64];
extern int porth_aot_threw;
int porth_aot_find(const uint8_t *bytes, size_t n);
void *porth_aot_alloc(int module);
int porth_aot_start(int module, void *instance);
int porth_aot_call(int module, int index, void *instance);
void *porth_aot_export(int module, int index, void *instance);
const char *porth_aot_trap_message(int trap);
extern int porth_aot_table_result;
uint32_t porth_aot_table_size(void *table);
int porth_aot_table_call(int module, void *table, uint32_t index);
void *porth_aot_memory_new(uint64_t initial, uint64_t maximum);
uint64_t porth_aot_memory_grow(void *memory, uint64_t delta);

// the page's functions the hooks call, set once (they are module constants, so they stay alive)
static jsval pw_aot_importer, pw_aot_referrer, pw_aot_allocator, pw_aot_freer;

static f64 pw_aot_import(void *instance, int import, int argc) {
  const jsval out = porf_call3(pw_aot_importer, JV_UNDEFINED, porf_box_num((f64)(uintptr_t)instance), porf_box_num((f64)import), porf_box_num((f64)argc));
  return porf_jv_val(out);
}

static void *pw_aot_import_ref(void *instance, int import) {
  const jsval out = porf_call2(pw_aot_referrer, JV_UNDEFINED, porf_box_num((f64)(uintptr_t)instance), porf_box_num((f64)import));
  return (void *)(uintptr_t)porf_jv_val(out);
}

// a memory's bytes: an ArrayBuffer the page made, which never moves
static uint8_t *pw_aot_memory(void *memory, uint64_t bytes) {
  const jsval buffer = porf_call2(pw_aot_allocator, JV_UNDEFINED, porf_box_num((f64)(uintptr_t)memory), porf_box_num((f64)bytes));
  if (porf_jv_type(buffer) == 0 || porf_jv_type(buffer) == 1) return NULL;
  return MEM + porf_jv_ptr(buffer) + 8;
}

static void pw_aot_memory_free(void *memory) {
  porf_call1(pw_aot_freer, JV_UNDEFINED, porf_box_num((f64)(uintptr_t)memory));
}
`;

const CompileError = globalThis.__porth_WebAssembly?.CompileError ?? Error;
const LinkError = globalThis.__porth_WebAssembly?.LinkError ?? Error;
const RuntimeError = globalThis.__porth_WebAssembly?.RuntimeError ?? Error;

// --- the C side, each call its own function: a Porffor.c block names only its function's parameters and locals

const setHooks = (importer, referrer, allocator, freer) => {
  Porffor.c`
    pw_aot_importer = ${importer};
    pw_aot_referrer = ${referrer};
    pw_aot_allocator = ${allocator};
    pw_aot_freer = ${freer};
    porth_aot_import_hook = pw_aot_import;
    porth_aot_import_ref_hook = pw_aot_import_ref;
    porth_aot_memory_hook = pw_aot_memory;
    porth_aot_memory_free_hook = pw_aot_memory_free;
  `;
};

const newMemory = (initial, maximum) => {
  let made = 0;
  Porffor.c`${made} = (f64)(uintptr_t)porth_aot_memory_new((uint64_t)NUM(${initial}), (uint64_t)NUM(${maximum}));`;
  return made;
};

const growMemory = (pointer, pages) => {
  let old = 0;
  Porffor.c`${old} = (f64)(int64_t)porth_aot_memory_grow((void *)(uintptr_t)NUM(${pointer}), (uint64_t)NUM(${pages}));`;
  return old;
};

const newCell = () => {
  let made = 0;
  Porffor.c`${made} = (f64)(uintptr_t)calloc(1, 8);`;
  return made;
};

const readCell = (pointer, kind) => {
  let out = 0;
  Porffor.c`{
    void *cell = (void *)(uintptr_t)NUM(${pointer});
    const int k = (int)NUM(${kind});
    ${out} = k == 0 ? (f64)*(int32_t *)cell : k == 1 ? (f64)*(int64_t *)cell : k == 2 ? (f64)*(float *)cell : *(double *)cell;
  }`;
  return out;
};

const writeCell = (pointer, kind, value) => {
  Porffor.c`{
    void *cell = (void *)(uintptr_t)NUM(${pointer});
    const int k = (int)NUM(${kind});
    const f64 v = NUM(${value});
    if (k == 0) *(int32_t *)cell = (int32_t)(int64_t)v;
      else if (k == 1) *(int64_t *)cell = (int64_t)v;
      else if (k == 2) *(float *)cell = (float)v;
      else *(double *)cell = v;
  }`;
};

// porth_aot_args, to the page and from it
const takeArgs = (buffer, n) => {
  Porffor.c`memcpy(PW_VIEW(${buffer}), porth_aot_args, (size_t)NUM(${n}) * 8);`;
};

const setThrew = () => {
  Porffor.c`porth_aot_threw = 1;`;
};
const takeThrew = () => {
  let threw = 0;
  Porffor.c`${threw} = porth_aot_threw; porth_aot_threw = 0;`;
  return threw;
};

const trapMessage = trap => {
  let out = '';
  Porffor.c`${out} = pw_str(porth_aot_trap_message((int)NUM(${trap})));`;
  return out;
};

// an export called with the first n of buffer's numbers: its result back in buffer[0], and its trap returned (0: none),
// in one crossing into C
const callExport = (buffer, n, module, slot, instance) => {
  let trap = 0;
  Porffor.c`{
    f64 *values = (f64 *)PW_VIEW(${buffer});
    memcpy(porth_aot_args, values, (size_t)NUM(${n}) * 8);
    ${trap} = porth_aot_call((int)NUM(${module}), (int)NUM(${slot}), (void *)(uintptr_t)NUM(${instance}));
    values[0] = porth_aot_args[0];
  }`;
  return trap;
};

// a table entry called with the first n of buffer's numbers: as callExport, and whether a result came back in kind[0]
const callTable = (buffer, n, module, table, entry, kind) => {
  let trap = 0;
  Porffor.c`{
    f64 *values = (f64 *)PW_VIEW(${buffer});
    memcpy(porth_aot_args, values, (size_t)NUM(${n}) * 8);
    ${trap} = porth_aot_table_call((int)NUM(${module}), (void *)(uintptr_t)NUM(${table}), (uint32_t)NUM(${entry}));
    values[0] = porth_aot_args[0];
    ((f64 *)PW_VIEW(${kind}))[0] = (f64)porth_aot_table_result;
  }`;
  return trap;
};

const tableSize = table => {
  let size = 0;
  Porffor.c`${size} = (f64)porth_aot_table_size((void *)(uintptr_t)NUM(${table}));`;
  return size;
};

const allocInstance = module => {
  let instance = 0;
  Porffor.c`${instance} = (f64)(uintptr_t)porth_aot_alloc((int)NUM(${module}));`;
  return instance;
};

const startInstance = (module, instance) => {
  let trap = 0;
  Porffor.c`${trap} = porth_aot_start((int)NUM(${module}), (void *)(uintptr_t)NUM(${instance}));`;
  return trap;
};

const exportAt = (module, slot, instance) => {
  let pointer = 0;
  Porffor.c`${pointer} = (f64)(uintptr_t)porth_aot_export((int)NUM(${module}), (int)NUM(${slot}), (void *)(uintptr_t)NUM(${instance}));`;
  return pointer;
};

const findModule = bytes => {
  const n = bytes.byteLength;
  let found = -1;
  Porffor.c`${found} = porth_aot_find((const uint8_t *)PW_VIEW(${bytes}), (size_t)NUM(${n}));`;
  return found;
};

let importTable = [], moduleTable = [];

// --- memories: by the address of their wasm_rt_memory_t

const memories = new Map();

// a memory's bytes, made or grown: a new ArrayBuffer, the bytes so far copied in and the old one detached
const allocate = (pointer, bytes) => {
  const record = memories.get(pointer);
  let buffer;
  try {
    buffer = new ArrayBuffer(bytes);
  } catch {
    return 0;
  }
  if (record === undefined) {
    memories.set(pointer, { buffer, object: null });
  } else {
    new Uint8Array(buffer).set(new Uint8Array(record.buffer));
    const old = record.buffer;
    record.buffer = buffer;
    try {
      old.transfer?.(0);
    } catch {}
  }
  return buffer;
};
const release = pointer => {
  memories.delete(pointer);
};

class Memory {
  constructor(descriptor, pointer) {
    if (pointer === undefined) {
      const initial = Math.max(0, Number(descriptor?.initial ?? descriptor?.minimum ?? 0) | 0);
      const maximum = descriptor?.maximum === undefined ? 65536 : Math.max(initial, Number(descriptor.maximum) | 0);
      pointer = newMemory(initial, maximum);
    }
    this._pointer = pointer;
    memories.get(pointer).object = this;
  }
  get buffer() {
    return memories.get(this._pointer).buffer;
  }
  grow(delta) {
    const old = growMemory(this._pointer, Math.max(0, Number(delta) | 0));
    if (old < 0) throw new RangeError('WebAssembly.Memory.grow(): Maximum memory size exceeded');
    return old;
  }
}

const memoryAt = pointer => memories.get(pointer)?.object ?? new Memory(null, pointer);

// --- globals: a cell of the module's, or one made for a value the page gave

const cellKinds = { u32: 0, u64: 1, f32: 2, f64: 3 };

class Global {
  constructor(descriptor, value, pointer, type) {
    if (pointer === undefined) {
      type = { i32: 'u32', i64: 'u64', f32: 'f32', f64: 'f64' }[descriptor?.value] ?? type ?? 'f64';
      pointer = newCell();
    }
    this._pointer = pointer;
    this._kind = cellKinds[type] ?? 3;
    if (value !== undefined) this.value = value;
  }
  get value() {
    return readCell(this._pointer, this._kind);
  }
  set value(given) {
    writeCell(this._pointer, this._kind, Number(given));
  }
  valueOf() {
    return this.value;
  }
}

// --- calls

const args = new Float64Array(64);
// instances by their address: what their imports are
const instances = new Map();
let thrown = null;

const toNumber = v => typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : Number(v ?? 0);

// an import called, its arguments in porth_aot_args
const callImport = (instance, id, argc) => {
  const fn = instances.get(instance)?.functions[id];
  takeArgs(args, argc);
  const given = [];
  for (let i = 0; i < argc; i++) given.push(args[i]);
  try {
    const out = fn(...given);
    // a void import's value is dropped (Emscripten's memcpy returns the heap's view)
    return importTable[id].result === 'void' ? 0 : toNumber(out);
  } catch (err) {
    thrown = err;
    setThrew();
    return 0;
  }
};

const importRef = (instance, id) => instances.get(instance)?.refs[id] ?? 0;

const trapped = trap => {
  if (takeThrew()) {
    const err = thrown;
    thrown = null;
    throw err;
  }
  throw new RuntimeError(trapMessage(trap));
};

// a module's function table, as the page reads it (Emscripten's embind calls through it): what get gives calls the
// entry by its type. Setting and growing it from the page are not done
const tableKind = new Float64Array(1);
class Table {
  constructor(module, pointer) {
    this._module = module;
    this._pointer = pointer;
    this._functions = [];
  }
  get length() {
    return tableSize(this._pointer);
  }
  get(index) {
    index = Number(index) >>> 0;
    if (index >= this.length) throw new RangeError(`WebAssembly.Table.get(): invalid address ${index}`);
    let fn = this._functions[index];
    if (fn === undefined) {
      const module = this._module, pointer = this._pointer;
      fn = this._functions[index] = (...given) => {
        // the entry's arity is the C side's: what the page leaves out is 0
        const count = Math.max(Math.min(given.length, 63), 16);
        for (let i = 0; i < count; i++) args[i] = toNumber(given[i]);
        const trap = callTable(args, count, module, pointer, index, tableKind);
        if (trap !== 0) trapped(trap);
        if (tableKind[0] < 0) throw new RuntimeError('porth: this table entry\'s type cannot be called from the page');
        return tableKind[0] === 1 ? args[0] : undefined;
      };
    }
    return fn;
  }
  set() {
    throw new RuntimeError('porth: a compiled WebAssembly module\'s table cannot be set from the page yet');
  }
  grow() {
    throw new RuntimeError('porth: a compiled WebAssembly module\'s table cannot be grown from the page yet');
  }
}

// an export as a function of the page's
const exportFunction = (module, index, instance, spec) => {
  const count = spec.params.length, returns = spec.result !== 'void';
  return (...given) => {
    for (let i = 0; i < count; i++) args[i] = toNumber(given[i]);
    const trap = callExport(args, count, module, index, instance);
    if (trap !== 0) trapped(trap);
    return returns ? args[0] : undefined;
  };
};

// --- the registry runtime/wasm.js asks

const instantiate = (module, importObject) => {
  const spec = moduleTable[module];
  const functions = [], refs = [];
  for (const id of spec.imports) {
    const desc = importTable[id];
    const scope = importObject?.[desc.module];
    if (scope === undefined || scope === null) throw new TypeError(`WebAssembly.Instance(): Import "${desc.module}": module is not an object or function`);
    const value = scope[desc.name];
    if (desc.kind === 'function') {
      if (typeof value !== 'function') throw new LinkError(`WebAssembly.Instance(): Import "${desc.module}" "${desc.name}": function import requires a callable`);
      functions[id] = value;
    } else if (desc.kind === 'memory') {
      if (!(value instanceof Memory)) throw new LinkError(`WebAssembly.Instance(): Import "${desc.module}" "${desc.name}": memory import must be a WebAssembly.Memory object`);
      refs[id] = value._pointer;
    } else if (desc.kind === 'global') {
      refs[id] = (value instanceof Global ? value : new Global(null, value, undefined, desc.type))._pointer;
    }
  }
  const instance = allocInstance(module);
  instances.set(instance, { functions, refs });
  const trap = startInstance(module, instance);
  if (trap !== 0) trapped(trap);
  const exports = {};
  for (let index = 0; index < spec.exports.length; index++) {
    const x = spec.exports[index];
    if (x.kind === 'function') exports[x.name] = exportFunction(module, index, instance, x);
    else if (x.kind === 'memory') exports[x.name] = memoryAt(exportAt(module, index, instance));
    else if (x.kind === 'global') exports[x.name] = new Global(null, undefined, exportAt(module, index, instance), x.type);
    else if (x.type === 'wasm_rt_funcref_table_t') exports[x.name] = new Table(module, exportAt(module, index, instance));
    // an externref table: not the page's yet
    else exports[x.name] = { length: 0, get: () => { throw new RuntimeError('porth: a compiled WebAssembly module\'s externref table cannot be read from the page yet'); } };
  }
  return Object.freeze(exports);
};

const moduleImports = module => moduleTable[module].imports.map(id => ({ module: importTable[id].module, name: importTable[id].name, kind: importTable[id].kind }));
const moduleExports = module => moduleTable[module].exports.map(x => ({ name: x.name, kind: x.kind }));

/** Called by the generated module (bin/porth.js) with the imports by id and the modules compiled in. */
export const registerAot = (imports, modules) => {
  importTable = imports;
  moduleTable = modules;
  setHooks(callImport, importRef, allocate, release);
  globalThis.__porth_wasmAot = { find: findModule, instantiate, moduleImports, moduleExports };
  // a memory or global the page makes can be one a compiled module imports
  const namespace = globalThis.__porth_WebAssembly;
  if (namespace) {
    namespace.Memory = Memory;
    namespace.Global = Global;
  }
};
