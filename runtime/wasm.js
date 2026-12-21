// WebAssembly, interpreted by wasmz (https://github.com/Ray-D-Song/wasmz). Only in programs that name WebAssembly.
// A module's linear memory lives outside porffor's heap, where no ArrayBuffer can point: `memory.buffer` is a
// mirror, copied in before the module runs and out after, and across every call the module makes to an import.
// i64 crosses as a number, tables and reference types don't cross at all.
import './native.js';

Porffor.c`
#include "wasmz.h"

static wasmz_engine_t *pw_wasm_engine_p;
static wasmz_store_t *pw_wasm_store_p;
static char pw_wasm_error[512];

static wasmz_engine_t *pw_wasm_engine(void) {
  if (!pw_wasm_engine_p) {
    pw_wasm_engine_p = wasmz_engine_new();
    pw_wasm_store_p = wasmz_store_new(pw_wasm_engine_p);
  }
  return pw_wasm_engine_p;
}

// keeps the message, frees the error: 1 when there was one
static int pw_wasm_failed(wasmz_error_t *e) {
  if (!e) return 0;
  snprintf(pw_wasm_error, sizeof(pw_wasm_error), "%s", wasmz_error_message(e));
  wasmz_error_delete(e);
  return 1;
}

static void pw_wasm_set(wasmz_val_t *v, int kind, double x) {
  v->kind = (wasmz_val_kind_t)kind;
  if (kind == WASMZ_VAL_I32) v->of.i32 = (int32_t)(int64_t)x;
  else if (kind == WASMZ_VAL_I64) v->of.i64 = (int64_t)x;
  else if (kind == WASMZ_VAL_F32) v->of.f32 = (float)x;
  else v->of.f64 = x;
}

static double pw_wasm_get(const wasmz_val_t *v) {
  if (v->kind == WASMZ_VAL_I32) return (double)v->of.i32;
  if (v->kind == WASMZ_VAL_I64) return (double)v->of.i64;
  if (v->kind == WASMZ_VAL_F32) return (double)v->of.f32;
  return v->of.f64;
}

// imports: the module calls pw_wasm_import, which hands the call to the js dispatcher by import id
#define PW_WASM_MAX_IMPORTS 4096
static int pw_wasm_import_result[PW_WASM_MAX_IMPORTS];
static jsval pw_wasm_dispatcher;
static double pw_wasm_args[64];
static int pw_wasm_argc;
static int pw_wasm_threw;
static int pw_wasm_call_failed;

static int pw_wasm_import(void *host_data, void *ctx, const wasmz_val_t *params, size_t param_count, wasmz_val_t *results, size_t result_count) {
  const int id = (int)(intptr_t)host_data;
  pw_wasm_argc = param_count > 64 ? 64 : (int)param_count;
  for (int i = 0; i < pw_wasm_argc; i++) pw_wasm_args[i] = pw_wasm_get(&params[i]);
  pw_wasm_threw = 0;
  const jsval out = porf_call1(pw_wasm_dispatcher, JV_UNDEFINED, porf_box_num((f64)id));
  if (pw_wasm_threw) {
    wasmz_context_trap(ctx, "an import threw");
    return 1;
  }
  if (result_count > 0) pw_wasm_set(&results[0], pw_wasm_import_result[id], porf_jv_val(out));
  return 0;
}
`;

const lastError = () => {
  let out = '';
  Porffor.c`${out} = pw_str(pw_wasm_error);`;
  return out;
};

class CompileError extends Error {}
class LinkError extends Error {}
class RuntimeError extends Error {}

// --- the binary's type, import and export sections: what a host must know before it can link

const kindOfType = { 0x7f: 0, 0x7e: 1, 0x7d: 2, 0x7c: 3, 0x7b: 4, 0x70: 6, 0x6f: 7 };
const externKinds = [ 'function', 'table', 'memory', 'global', 'tag' ];

const readSections = bytes => {
  let at = 8;
  const leb = () => {
    let value = 0, shift = 1;
    for (;;) {
      const byte = bytes[at++];
      value += (byte & 0x7f) * shift;
      if (byte < 0x80) return value;
      shift *= 128;
    }
  };
  const name = () => {
    const length = leb(), text = new TextDecoder().decode(bytes.subarray(at, at + length));
    at += length;
    return text;
  };
  const limits = () => {
    const flags = leb(), minimum = leb();
    return { minimum, maximum: (flags & 1) !== 0 ? leb() : undefined };
  };
  const types = [], imports = [], exports = [];
  if (bytes.length < 8 || bytes[0] !== 0 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) throw new CompileError('WebAssembly: not a wasm binary');
  while (at < bytes.length) {
    const id = bytes[at++], size = leb(), end = at + size;
    if (id === 1) {
      for (let count = leb(); count > 0; count--) {
        // anything but a plain function type (gc's rec groups and structs) has no host-callable shape
        if (bytes[at++] !== 0x60) throw new CompileError('WebAssembly: only function types are supported');
        const params = [], results = [];
        for (let n = leb(); n > 0; n--) params.push(kindOfType[bytes[at++]] ?? 0);
        for (let n = leb(); n > 0; n--) results.push(kindOfType[bytes[at++]] ?? 0);
        types.push({ params, results });
      }
    } else if (id === 2) {
      for (let count = leb(); count > 0; count--) {
        const entry = { module: name(), name: name(), kind: externKinds[bytes[at++]] };
        if (entry.kind === 'function') entry.type = types[leb()];
        else if (entry.kind === 'table') { at++; entry.limits = limits(); }
        else if (entry.kind === 'memory') entry.limits = limits();
        else if (entry.kind === 'global') { entry.valueKind = kindOfType[bytes[at++]] ?? 0; entry.mutable = bytes[at++] === 1; }
        else { at++; leb(); }
        imports.push(entry);
      }
    } else if (id === 7) {
      for (let count = leb(); count > 0; count--) {
        const entry = { name: name(), kind: externKinds[bytes[at++]] };
        entry.index = leb();
        exports.push(entry);
      }
    }
    at = end;
  }
  return { imports, exports };
};

const bytesOf = source => source instanceof Uint8Array ? source : new Uint8Array(source.buffer ?? source, source.byteOffset ?? 0, source.byteLength);

class Module {
  constructor(source) {
    // a copy: the caller's buffer is theirs to change
    const bytes = bytesOf(source).slice(), size = bytes.length;
    // a module compiled into the program (runtime/wasm-aot.js) runs as compiled code
    const aot = globalThis.__porth_wasmAot, compiled = aot ? aot.find(bytes) : -1;
    if (compiled >= 0) {
      this._aot = compiled;
      this._imports = aot.moduleImports(compiled);
      this._exports = aot.moduleExports(compiled);
      return;
    }
    const sections = readSections(bytes);
    let handle = 0;
    Porffor.c`{
      wasmz_module_t *m = NULL;
      if (!pw_wasm_failed(wasmz_module_new(pw_wasm_engine(), (const uint8_t *)PW_VIEW(${bytes}), (size_t)NUM(${size}), &m))) ${handle} = (f64)(uintptr_t)m;
    }`;
    if (handle === 0) throw new CompileError(`WebAssembly.Module: ${lastError()}`);
    this._handle = handle;
    this._imports = sections.imports;
    this._exports = sections.exports;
  }
  static imports(module) { return module._imports.map(x => ({ module: x.module, name: x.name, kind: x.kind })); }
  static exports(module) { return module._exports.map(x => ({ name: x.name, kind: x.kind })); }
  static customSections() { return []; }
}

// --- imports

const importFunctions = [], importResults = [];
let importError = null;
// the instance whose export is running: its memory mirror is what an import reads and writes
const running = [];

const argAt = slot => {
  let out = 0;
  Porffor.c`${out} = pw_wasm_args[(int)NUM(${slot})];`;
  return out;
};

const dispatchImport = id => {
  let count = 0;
  Porffor.c`${count} = pw_wasm_argc;`;
  const args = [];
  for (let i = 0; i < count; i++) args.push(argAt(i));
  const instance = running[running.length - 1];
  instance._memory._pull();
  let result = 0;
  try {
    result = importFunctions[id](...args);
  } catch (err) {
    importError = err;
    Porffor.c`pw_wasm_threw = 1;`;
  }
  instance._memory._push();
  // i32 results wrap like ToInt32
  if (importResults[id] === 0) return Number(result) | 0;
  return result === undefined ? 0 : Number(result);
};
globalThis.__porth_wasmDispatch = dispatchImport;
const setDispatcher = fn => {
  Porffor.c`pw_wasm_dispatcher = ${fn};`;
};
setDispatcher(dispatchImport);

const defineImportFunction = (linker, moduleName, fieldName, type, fn) => {
  const id = importFunctions.length;
  importFunctions.push(fn);
  importResults.push(type.results.length > 0 ? type.results[0] : -1);
  const params = new Int32Array(type.params), paramCount = type.params.length;
  const results = new Int32Array(type.results), resultCount = type.results.length;
  const resultKind = type.results.length > 0 ? type.results[0] : 0;
  let ok = 0;
  Porffor.c`{
    char *mod = pw_cstr(${moduleName}), *field = pw_cstr(${fieldName});
    const int slot = (int)NUM(${id});
    if (slot < PW_WASM_MAX_IMPORTS) {
      pw_wasm_import_result[slot] = (int)NUM(${resultKind});
      ${ok} = !pw_wasm_failed(wasmz_linker_define_func((wasmz_linker_t *)(uintptr_t)NUM(${linker}), mod, field,
        (const wasmz_val_kind_t *)PW_VIEW(${params}), (size_t)NUM(${paramCount}), (const wasmz_val_kind_t *)PW_VIEW(${results}), (size_t)NUM(${resultCount}),
        pw_wasm_import, (void *)(intptr_t)slot));
    } else snprintf(pw_wasm_error, sizeof(pw_wasm_error), "too many imported functions");
    free(mod);
    free(field);
  }`;
  if (ok === 0) throw new LinkError(`WebAssembly.Instance: import ${moduleName}.${fieldName}: ${lastError()}`);
};

const defineImportGlobal = (linker, moduleName, fieldName, kind, value) => {
  const number = Number(value);
  let ok = 0;
  Porffor.c`{
    char *mod = pw_cstr(${moduleName}), *field = pw_cstr(${fieldName});
    wasmz_val_t v;
    pw_wasm_set(&v, (int)NUM(${kind}), NUM(${number}));
    ${ok} = !pw_wasm_failed(wasmz_linker_define_global((wasmz_linker_t *)(uintptr_t)NUM(${linker}), mod, field, v));
    free(mod);
    free(field);
  }`;
  if (ok === 0) throw new LinkError(`WebAssembly.Instance: import ${moduleName}.${fieldName}: ${lastError()}`);
};

// --- memory: the instance's own, mirrored in an ArrayBuffer

const bufferOf = (shared, bytes) => shared ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes);

class Memory {
  constructor(descriptor) {
    // one made by the page, to be imported: instances define their own, so this only holds the size asked for
    this._instance = 0;
    // shared with no one, there being no workers, but of the type a page asking for shared memory expects
    this._shared = descriptor?.shared === true;
    this._mirror = bufferOf(this._shared, (descriptor?.initial ?? 0) * 65536);
  }
  get buffer() { return this._mirror; }
  _size() {
    const instance = this._instance;
    let out = 0;
    Porffor.c`${out} = (f64)wasmz_instance_memory_size((wasmz_instance_t *)(uintptr_t)NUM(${instance}));`;
    return out;
  }
  // the module's bytes into the mirror; a memory that grew gets a new mirror, as a grown buffer is a new one
  _pull() {
    const instance = this._instance;
    if (instance === 0) return;
    const size = this._size();
    if (this._mirror.byteLength !== size) this._mirror = new ArrayBuffer(size);
    const mirror = this._mirror;
    Porffor.c`memcpy(PW_ARRAYBUFFER(${mirror}), wasmz_instance_memory((wasmz_instance_t *)(uintptr_t)NUM(${instance})), (size_t)NUM(${size}));`;
  }
  // the mirror into the module's bytes
  _push() {
    const instance = this._instance;
    if (instance === 0) return;
    const mirror = this._mirror, size = Math.min(mirror.byteLength, this._size());
    Porffor.c`memcpy(wasmz_instance_memory((wasmz_instance_t *)(uintptr_t)NUM(${instance})), PW_ARRAYBUFFER(${mirror}), (size_t)NUM(${size}));`;
  }
  grow(pages) {
    const instance = this._instance, before = this._mirror.byteLength / 65536;
    if (instance === 0) {
      const grown = bufferOf(this._shared, (before + pages) * 65536);
      new Uint8Array(grown).set(new Uint8Array(this._mirror));
      this._mirror = grown;
      return before;
    }
    let got = -1;
    Porffor.c`${got} = (f64)wasmz_instance_memory_grow((wasmz_instance_t *)(uintptr_t)NUM(${instance}), (uint64_t)NUM(${pages}));`;
    if (got < 0) throw new RangeError('WebAssembly.Memory.grow: could not grow');
    // what the page wrote to the old mirror stays: the new one starts as it, not as the module's copy
    const grown = new ArrayBuffer(this._size());
    new Uint8Array(grown).set(new Uint8Array(this._mirror));
    this._mirror = grown;
    return before;
  }
}

class Table {
  constructor(descriptor) { this.length = descriptor?.initial ?? 0; }
  get() { return null; }
  set() {}
  grow(delta) {
    const before = this.length;
    this.length += delta;
    return before;
  }
}

class Global {
  constructor(descriptor, value) {
    this.value = value ?? 0;
    this._mutable = !!descriptor?.mutable;
  }
  valueOf() { return this.value; }
}

// --- instances

const argBuffer = new Float64Array(64);

// an exported function's index and value kinds, or null when the export is something else
const exportSignature = (handle, name) => {
  const kinds = new Int32Array(64);
  let slot = -1, paramCount = 0, resultCount = 0, resultKind = 0;
  Porffor.c`{
    char *field = pw_cstr(${name});
    uint32_t fi = 0;
    size_t pc = 0, rc = 0;
    if (wasmz_instance_export_func_info((wasmz_instance_t *)(uintptr_t)NUM(${handle}), field, &fi, &pc, &rc) == 0) {
      wasmz_val_kind_t rk[8];
      size_t pn = 0, rn = 0;
      wasmz_instance_func_sig((wasmz_instance_t *)(uintptr_t)NUM(${handle}), fi, (wasmz_val_kind_t *)PW_VIEW(${kinds}), 64, &pn, rk, 8, &rn);
      ${slot} = (f64)fi;
      ${paramCount} = (f64)pc;
      ${resultCount} = (f64)rc;
      if (rc > 0) ${resultKind} = (f64)rk[0];
    }
    free(field);
  }`;
  return slot < 0 ? null : { slot, kinds, paramCount, resultCount, resultKind };
};

const callExport = (handle, slot, kinds, given, paramCount, resultCount, resultKind) => {
  let out = 0;
  Porffor.c`{
    wasmz_val_t in[64], res[8];
    const double *values = (const double *)PW_VIEW(${given});
    const wasmz_val_kind_t *want = (const wasmz_val_kind_t *)PW_VIEW(${kinds});
    const size_t pc = (size_t)NUM(${paramCount}), rc = (size_t)NUM(${resultCount});
    for (size_t i = 0; i < pc; i++) pw_wasm_set(&in[i], (int)want[i], values[i]);
    for (size_t i = 0; i < rc && i < 8; i++) pw_wasm_set(&res[i], (int)NUM(${resultKind}), 0);
    pw_wasm_call_failed = pw_wasm_failed(wasmz_instance_call_index((wasmz_instance_t *)(uintptr_t)NUM(${handle}), (uint32_t)NUM(${slot}), in, pc, res, rc));
    if (!pw_wasm_call_failed && rc > 0) ${out} = pw_wasm_get(&res[0]);
  }`;
  return out;
};

const callFailed = () => {
  let out = 0;
  Porffor.c`${out} = pw_wasm_call_failed;`;
  return out !== 0;
};

class Instance {
  constructor(module, imports = {}) {
    if (module._aot !== undefined) {
      this.exports = globalThis.__porth_wasmAot.instantiate(module._aot, imports);
      return;
    }
    let linker = 0;
    Porffor.c`${linker} = (f64)(uintptr_t)wasmz_linker_new();`;
    for (const entry of module._imports) {
      const value = imports?.[entry.module]?.[entry.name];
      if (entry.kind === 'function') {
        if (typeof value !== 'function') throw new LinkError(`WebAssembly.Instance: import ${entry.module}.${entry.name} is not a function`);
        defineImportFunction(linker, entry.module, entry.name, entry.type, value);
      } else if (entry.kind === 'global') {
        defineImportGlobal(linker, entry.module, entry.name, entry.valueKind, value instanceof Global ? value.value : value);
      } else if (entry.kind !== 'memory' && entry.kind !== 'table') {
        throw new LinkError(`WebAssembly.Instance: cannot import a ${entry.kind} (${entry.module}.${entry.name})`);
      }
    }
    const moduleHandle = module._handle;
    let handle = 0;
    Porffor.c`{
      wasmz_instance_t *inst = NULL;
      pw_wasm_engine();
      if (!pw_wasm_failed(wasmz_instance_new_with_linker(pw_wasm_store_p, (wasmz_module_t *)(uintptr_t)NUM(${moduleHandle}), (wasmz_linker_t *)(uintptr_t)NUM(${linker}), &inst))) ${handle} = (f64)(uintptr_t)inst;
    }`;
    if (handle === 0) throw new LinkError(`WebAssembly.Instance: ${lastError()}`);
    this._handle = handle;
    this._memory = new Memory();
    this._memory._instance = handle;
    this._memory._pull();

    const exports = {};
    for (const entry of module._exports) {
      if (entry.kind === 'function') exports[entry.name] = this._exportFunction(entry.name);
      else if (entry.kind === 'memory') exports[entry.name] = this._memory;
      else if (entry.kind === 'table') exports[entry.name] = new Table();
      else if (entry.kind === 'global') exports[entry.name] = new Global({ mutable: false }, this._readGlobal(entry.name));
    }
    this.exports = Object.freeze(exports);

    // the start function, if the module has one, ran inside instance_new: what it wrote is in the mirror already
  }
  _readGlobal(name) {
    const handle = this._handle;
    let out = 0;
    Porffor.c`{
      char *field = pw_cstr(${name});
      wasmz_global_t *g = wasmz_instance_export_global((wasmz_instance_t *)(uintptr_t)NUM(${handle}), field);
      if (g) {
        const wasmz_val_t v = wasmz_global_get(g);
        ${out} = pw_wasm_get(&v);
        wasmz_global_delete(g);
      }
      free(field);
    }`;
    return out;
  }
  _exportFunction(name) {
    const signature = exportSignature(this._handle, name);
    if (signature === null) return () => { throw new RuntimeError(`WebAssembly: ${name} is not a function export`); };
    const instance = this, memory = this._memory, handle = this._handle;
    const { slot, kinds, paramCount, resultCount, resultKind } = signature;
    return (...values) => {
      for (let i = 0; i < paramCount; i++) argBuffer[i] = i < values.length ? Number(values[i]) : 0;
      memory._push();
      running.push(instance);
      const out = callExport(handle, slot, kinds, argBuffer, paramCount, resultCount, resultKind);
      running.pop();
      memory._pull();
      if (callFailed()) {
        const thrown = importError;
        importError = null;
        throw thrown ?? new RuntimeError(lastError());
      }
      return resultCount > 0 ? out : undefined;
    };
  }
}

const instantiate = (source, imports) => {
  try {
    if (source instanceof Module) return Promise.resolve(new Instance(source, imports));
    const module = new Module(source);
    return Promise.resolve({ module, instance: new Instance(module, imports) });
  } catch (err) {
    return Promise.reject(err);
  }
};

globalThis.__porth_WebAssembly = {
  Module, Instance, Memory, Table, Global, CompileError, LinkError, RuntimeError,
  validate(source) {
    const bytes = bytesOf(source).slice(), size = bytes.length;
    // feature probes (small modules) fail unless PORTH_WASM_SIMD=1, so libraries pick their plain builds: wasmz
    // crashes in the simd build of meshoptimizer's decoder
    if (size < 256 && !process.env.PORTH_WASM_SIMD) return false;
    let ok = 0;
    Porffor.c`${ok} = !pw_wasm_failed(wasmz_validate((const uint8_t *)PW_VIEW(${bytes}), (size_t)NUM(${size})));`;
    return ok !== 0;
  },
  compile(source) {
    try {
      return Promise.resolve(new Module(source));
    } catch (err) {
      return Promise.reject(err);
    }
  },
  instantiate,
  compileStreaming: response => Promise.resolve(response).then(x => x.arrayBuffer()).then(x => new Module(x)),
  instantiateStreaming: (response, imports) => Promise.resolve(response).then(x => x.arrayBuffer()).then(x => instantiate(x, imports)),
};
