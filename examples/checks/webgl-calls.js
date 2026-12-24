// WebGL2's uniform and draw calls, each checked by what the shader sees: every size and type, given as typed arrays, plain
// arrays, views into a larger buffer, with an offset and a length; what must do nothing or raise an error; and what a
// queue of calls can get wrong: values changed right after the call, more commands than the ring holds, large copies.
//
//   porth build examples/checks/webgl-calls.js -o out
//   ./out/webgl-calls && PORTH_GL_THREAD=0 ./out/webgl-calls
// prints a line a check and exits 1 if one failed (with PORTH_HIDDEN=1 it needs PORTH_ALWAYS_RENDER=1 for its frames).
// It runs in a browser too, the lines in its console.
let failed = 0, count = 0;
const check = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want), ok = a === b;
  count++;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: got ${a}, want ${b}`}`);
};
const thrown = f => { try { f(); return 'nothing'; } catch (e) { return e.constructor.name; } };

const canvas = document.createElement('canvas');
canvas.width = 64;
canvas.height = 64;
document.body.appendChild(canvas);
const gl = canvas.getContext('webgl2');
gl.getExtension('EXT_color_buffer_float');
const error = () => { const e = gl.getError(); for (const k of [ 'NO_ERROR', 'INVALID_ENUM', 'INVALID_VALUE', 'INVALID_OPERATION', 'INVALID_FRAMEBUFFER_OPERATION' ]) if (gl[k] === e) return k; return e; };

const compile = (type, source) => {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) console.log(`FAIL shader: ${gl.getShaderInfoLog(shader)}`);
  return shader;
};
const link = (vertex, fragment) => {
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragment));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) console.log(`FAIL program: ${gl.getProgramInfoLog(program)}`);
  return program;
};

// every uniform is an array of two; the fragment at x writes its element's x-th column
const vectors = [ [ 'float', 1, 'f' ], [ 'vec2', 2, 'f' ], [ 'vec3', 3, 'f' ], [ 'vec4', 4, 'f' ], [ 'int', 1, 'i' ], [ 'ivec2', 2, 'i' ], [ 'ivec3', 3, 'i' ], [ 'ivec4', 4, 'i' ], [ 'uint', 1, 'ui' ], [ 'uvec2', 2, 'ui' ], [ 'uvec3', 3, 'ui' ], [ 'uvec4', 4, 'ui' ] ];
const matrices = [ [ 2, 2 ], [ 3, 3 ], [ 4, 4 ], [ 2, 3 ], [ 3, 2 ], [ 2, 4 ], [ 4, 2 ], [ 3, 4 ], [ 4, 3 ] ];
const wide = (n, x) => `vec4(${x}${', 0.0'.repeat(4 - n)})`, fragments = [], declared = [];
const spots = new Map(); // a uniform's name to its first fragment and how many of them it takes
for (const [ type, n ] of vectors) {
  declared.push(`uniform ${type} u_${type}[2];`);
  spots.set(`u_${type}`, { at: fragments.length, columns: 1, rows: n });
  for (let i = 0; i < 2; i++) fragments.push(wide(n, n === 1 ? `float(u_${type}[${i}])` : `vec${n}(u_${type}[${i}])`));
}
for (const [ c, r ] of matrices) {
  const type = `mat${c}x${r}`;
  declared.push(`uniform ${type} u_${type}[2];`);
  spots.set(`u_${type}`, { at: fragments.length, columns: c, rows: r });
  for (let i = 0; i < 2; i++) for (let k = 0; k < c; k++) fragments.push(wide(r, `u_${type}[${i}][${k}]`));
}
const width = fragments.length, whole = `#version 300 es
void main() { gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0); }`;
const program = link(whole, `#version 300 es
precision highp float; precision highp int; out vec4 color;
${declared.join('\n')}
void main() { int x = int(gl_FragCoord.x); ${fragments.map((f, i) => `if (x == ${i}) color = ${f};`).join('\n')} }`);
const second = link(whole, `#version 300 es
precision highp float; out vec4 color; uniform vec4 u_only; void main() { color = u_only; }`);
const target = gl.createTexture(), framebuffer = gl.createFramebuffer();
gl.bindTexture(gl.TEXTURE_2D, target);
gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, 1, 0, gl.RGBA, gl.FLOAT, null);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
gl.viewport(0, 0, width, 1);
gl.useProgram(program);
const places = new Map([ ...spots.keys() ].map(name => [ name, gl.getUniformLocation(program, name) ]));
check('a framebuffer of floats', [ gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE, error() ], [ true, 'NO_ERROR' ]);

// both elements of a uniform, as the shader has them
const read = name => {
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  const pixels = new Float32Array(width * 4), { at, columns, rows } = spots.get(name), out = [];
  gl.readPixels(0, 0, width, 1, gl.RGBA, gl.FLOAT, pixels);
  for (let i = 0; i < 2 * columns; i++) for (let k = 0; k < rows; k++) out.push(pixels[(at + i) * 4 + k]);
  return out;
};
const ramp = (n, first = 1) => Array.from({ length: n }, (_, i) => first + i);
const zeros = n => ramp(n).fill(0);

const calls = [
  ...vectors.map(([ type, n, kind ]) => ({ name: `u_${type}`, call: `uniform${n}${kind}v`, size: n, View: kind === 'f' ? Float32Array : kind === 'i' ? Int32Array : Uint32Array, set: (l, ...a) => gl[`uniform${n}${kind}v`](l, ...a) })),
  ...matrices.map(([ c, r ]) => { const call = `uniformMatrix${c === r ? c : `${c}x${r}`}fv`; return { name: `u_mat${c}x${r}`, call, size: c * r, View: Float32Array, set: (l, ...a) => gl[call](l, false, ...a) }; }),
];
for (const { name, call, size, View, set } of calls) {
  const l = places.get(name), clear = () => { set(l, new View(size * 2)); };
  // each way of giving the values, and what both elements hold after
  const ways = {
    'one element': [ () => set(l, new View(ramp(size))), [ ...ramp(size), ...zeros(size) ] ],
    'two elements': [ () => set(l, new View(ramp(size * 2))), ramp(size * 2) ],
    'more elements than the shader has': [ () => set(l, new View(ramp(size * 5))), ramp(size * 2) ],
    'a plain array': [ () => set(l, ramp(size, 5)), [ ...ramp(size, 5), ...zeros(size) ] ],
    'an array of another type': [ () => set(l, new Float64Array(ramp(size, 2))), [ ...ramp(size, 2), ...zeros(size) ] ],
    'a view into a buffer': [ () => set(l, new View(new View(ramp(size + 6)).buffer, 12, size)), [ ...ramp(size, 4), ...zeros(size) ] ],
    'a subarray': [ () => set(l, new View(ramp(size + 6)).subarray(2, 2 + size)), [ ...ramp(size, 3), ...zeros(size) ] ],
    'an offset': [ () => set(l, new View(ramp(size * 2)), size), [ ...ramp(size, size + 1), ...zeros(size) ] ],
    'an offset and a length': [ () => set(l, new View(ramp(size * 3)), 1, size), [ ...ramp(size, 2), ...zeros(size) ] ],
    'a length of 0': [ () => set(l, new View(ramp(size * 2)), 0, 0), ramp(size * 2) ],
    'a plain array with an offset and a length': [ () => set(l, ramp(size * 3), 2, size), [ ...ramp(size, 3), ...zeros(size) ] ],
    'offset and length undefined': [ () => set(l, new View(ramp(size)), undefined, undefined), [ ...ramp(size), ...zeros(size) ] ],
    'a class of its own': [ () => set(l, new (class extends View {})(ramp(size, 7))), [ ...ramp(size, 7), ...zeros(size) ] ],
    'a null location': [ () => set(null, new View(ramp(size))), zeros(size * 2) ],
    'an undefined location': [ () => set(undefined, new View(ramp(size))), zeros(size * 2) ],
  };
  const got = [], want = [];
  for (const way in ways) {
    clear();
    const [ go, holds ] = ways[way], threw = thrown(go);
    got.push([ way, threw, error(), read(name) ]);
    want.push([ way, 'nothing', 'NO_ERROR', holds ]);
  }
  const wrong = got.flatMap((g, i) => JSON.stringify(g) === JSON.stringify(want[i]) ? [] : [ g ]);
  check(`${call}: ${got.length} ways to give values`, wrong, []);
  // lengths that hold no whole number of elements, and parts that reach past the end: an error, and nothing set
  const lengths = size === 1 ? [ 0 ] : [ 0, size - 1, size + 1 ];
  const parts = [ [ size + 1 ], [ 1, size ], [ 0, size + 1 ], [ -1 ], [ size ] ];
  clear();
  check(`${call}: lengths of ${lengths.join(', ')}`, lengths.map(n => { set(l, new View(ramp(n))); return error(); }), lengths.map(() => 'INVALID_VALUE'));
  check(`${call}: parts past the end`, parts.map(p => { set(l, new View(ramp(size)), ...p); return error(); }), parts.map(() => 'INVALID_VALUE'));
  check(`${call}: nothing set by them`, read(name), zeros(size * 2));
}

for (const [ c, r ] of matrices) {
  const name = `u_mat${c}x${r}`, call = `uniformMatrix${c === r ? c : `${c}x${r}`}fv`, of = first => ramp(c * r).map(i => first + ((i - 1) % r) * c + Math.floor((i - 1) / r));
  gl[call](places.get(name), true, new Float32Array(ramp(c * r)));
  const one = read(name).slice(0, c * r);
  gl[call](places.get(name), true, new Float32Array(ramp(c * r * 2)));
  check(`${call}: transposed`, [ one, read(name) ], [ of(1), [ ...of(1), ...of(1 + c * r) ] ]);
}
{
  const l = places.get('u_mat2x3'), rows = [ 1, 2, 3, 4, 5, 6 ];
  gl.uniformMatrix2x3fv(l, 'yes', new Float32Array(rows));
  check('transposed for anything true', read('u_mat2x3').slice(0, 6), [ 1, 3, 5, 2, 4, 6 ]);
  gl.uniformMatrix2x3fv(l, 0, new Float32Array(rows));
  check('not transposed for 0', read('u_mat2x3').slice(0, 6), rows);
}

// numbers the types do not hold as they are
{
  const last = (set, name, n) => { set(places.get(name)); return read(name).slice(0, n); };
  check('uniform1f of 0.1', last(l => gl.uniform1f(l, 0.1), 'u_float', 1), [ Math.fround(0.1) ]);
  check('uniform4f', last(l => gl.uniform4f(l, 1, -2, 3.5, 1e10), 'u_vec4', 4), [ 1, -2, 3.5, Math.fround(1e10) ]);
  check('uniform3i', last(l => gl.uniform3i(l, -1, 2.9, -3.9), 'u_ivec3', 3), [ -1, 2, -3 ]);
  check('uniform2ui', last(l => gl.uniform2ui(l, 7, 4294967295), 'u_uvec2', 2), [ 7, 4294967296 ]);
  check('uniform1f with a null location', [ thrown(() => gl.uniform1f(null, 5)), thrown(() => gl.uniform1f(undefined, 5)), error() ], [ 'nothing', 'nothing', 'NO_ERROR' ]);
  // another program's uniforms are out of reach until it is used
  const only = gl.getUniformLocation(second, 'u_only');
  gl.useProgram(second);
  gl.uniform4fv(only, new Float32Array([ 9, 8, 7, 6 ]));
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  const pixel = new Float32Array(4);
  gl.readPixels(3, 0, 1, 1, gl.RGBA, gl.FLOAT, pixel);
  check('a second program', [ [ ...pixel ], error() ], [ [ 9, 8, 7, 6 ], 'NO_ERROR' ]);
  gl.uniform4fv(only, new Float32Array(8));
  const several = error();
  gl.uniform3fv(only, new Float32Array(3));
  check('two elements for one, three values for four', [ several, error() ], [ 'INVALID_OPERATION', 'INVALID_OPERATION' ]);
  gl.useProgram(program);
}

// where porth is known to answer as no browser does: told, not checked
{
  const note = (name, got) => console.log(`note ${name}: ${JSON.stringify(got)}`);
  const l = places.get('u_vec4'), gone = new Float32Array([ 1, 2, 3, 4 ]);
  gl.uniform4fv(l, new Float32Array(8));
  gone.buffer.transfer();
  gl.uniform4fv(l, gone);
  note('an array whose buffer was transferred (length 0, INVALID_VALUE: porffor leaves the view as it was)', [ gone.length, error(), read('u_vec4') ]);
  const grows = new ArrayBuffer(16, { maxByteLength: 64 }), view = new Float32Array(grows), out = [];
  for (const bytes of [ 16, 32, 20 ]) {
    grows.resize(bytes);
    for (let i = 0; i < view.length; i++) view[i] = i + bytes;
    gl.uniform4fv(l, new Float32Array(8));
    out.push([ view.length, thrown(() => gl.uniform4fv(l, view)), error(), read('u_vec4') ]);
  }
  note('a view of a buffer that grows (a browser throws a TypeError)', out);
  note('an object that is no location (a TypeError too)', [ thrown(() => gl.uniform1f({}, 5)), thrown(() => gl.uniform1fv({}, new Float32Array(1))), error() ]);
  note('a number whose valueOf throws (its error)', [ thrown(() => gl.uniform1f(places.get('u_float'), { valueOf() { throw new RangeError('oops'); } })), error() ]);
  note('values that are no array (TypeErrors)', [ 5, null, undefined, 'abcd', {} ].map(v => [ thrown(() => gl.uniform4fv(l, v)), error() ]));
  const { uniform1f, uniform4fv } = gl;
  note('calls without their context (TypeErrors)', [ thrown(() => uniform1f(places.get('u_float'), 5)), thrown(() => uniform4fv(l, new Float32Array(4))), error() ]);
  gl.useProgram(second);
  gl.uniform4fv(l, new Float32Array(4));
  note('a location of another program (INVALID_OPERATION)', error());
  gl.useProgram(program);
}

// the calls taken as functions, and replaced on the context as tools that record them do
{
  const l = places.get('u_mat4x4'), proto = Object.getPrototypeOf(gl), own = proto.uniformMatrix4fv, { uniformMatrix4fv } = gl;
  uniformMatrix4fv.call(gl, l, false, new Float32Array(ramp(16)));
  check('taken off the context', read('u_mat4x4').slice(0, 16), ramp(16));
  let seen = 0;
  gl.uniformMatrix4fv = function (...a) { seen += a[2][0]; return own.apply(this, a); };
  const set = v => gl.uniformMatrix4fv(l, false, v);
  set(new Float32Array(ramp(16, 3)));
  check('replaced on the context', [ seen, read('u_mat4x4').slice(0, 16) ], [ 3, ramp(16, 3) ]);
  delete gl.uniformMatrix4fv;
  set(new Float32Array(ramp(16, 4)));
  check('and put back', [ seen, read('u_mat4x4').slice(0, 16) ], [ 3, ramp(16, 4) ]);
  check('nothing returned', [ typeof gl.uniformMatrix4fv(l, false, new Float32Array(16)), typeof gl.uniform1f(places.get('u_float'), 1), typeof gl.drawArrays(gl.TRIANGLES, 0, 3) ], [ 'undefined', 'undefined', 'undefined' ]);
}

// calls that throw on their way leave nothing behind: no command half written, the ones after as they should be
{
  const oops = () => { throw new RangeError('oops'); }, l = places.get('u_vec4'), m = places.get('u_mat4x4'), before = [ 4, 3, 2, 1 ];
  const throwing = {
    'a value of an array': () => gl.uniform4fv(l, [ 1, { valueOf: oops }, 3, 4 ]),
    'a list': () => gl.uniform4fv(l, { [Symbol.iterator]: oops }),
    'a value of a matrix': () => gl.uniformMatrix4fv(m, false, ramp(16).map(i => i === 9 ? { valueOf: oops } : i)),
  };
  for (const name in throwing) {
    gl.uniform4fv(l, before);
    gl.uniformMatrix4fv(m, false, new Float32Array(16).fill(5));
    const threw = thrown(throwing[name]), after = [ read('u_vec4').slice(0, 4), read('u_mat4x4').slice(0, 16).every(x => x === 5), error() ];
    gl.uniform4fv(l, new Float32Array([ 5, 6, 7, 8 ]));
    check(`${name} that throws`, [ threw, ...after, read('u_vec4').slice(0, 4) ], [ 'RangeError', before, true, 'NO_ERROR', [ 5, 6, 7, 8 ] ]);
  }
  gl.uniform4fv = oops;
  const threw = thrown(() => gl.uniform4fv(l, before));
  delete gl.uniform4fv;
  gl.uniform4fv(l, before);
  check('a method replaced by one that throws', [ threw, read('u_vec4').slice(0, 4), error() ], [ 'RangeError', before, 'NO_ERROR' ]);
  const none = null;
  check('no context', [ thrown(() => none.uniform4fv(l, before)), thrown(() => gl.uniform5fv(l, before)) ], [ 'TypeError', 'TypeError' ]);
}

// the constants are read-only, on the class and on its prototype
{
  const proto = WebGL2RenderingContext.prototype, told = o => { const d = Object.getOwnPropertyDescriptor(o, 'DEPTH_TEST'); return d && [ d.value, d.writable, d.enumerable, d.configurable ]; };
  check('a constant', [ gl.DEPTH_TEST, WebGL2RenderingContext.DEPTH_TEST, told(proto), told(WebGL2RenderingContext), told(gl) ], [ 2929, 2929, [ 2929, false, true, false ], [ 2929, false, true, false ], undefined ]);
  check('a constant written', [ thrown(() => { gl.DEPTH_TEST = 1; }), thrown(() => { WebGL2RenderingContext.DEPTH_TEST = 1; }), gl.DEPTH_TEST, WebGL2RenderingContext.DEPTH_TEST ], [ 'TypeError', 'TypeError', 2929, 2929 ]);
  const seen = [];
  for (const name in gl) if (name === 'DEPTH_TEST' || name === 'RGBA32F') seen.push(name);
  check('constants in a walk over the context', seen.sort(), [ 'DEPTH_TEST', 'RGBA32F' ]);
}

// draws: what they take, and their errors
{
  const index = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([ 9, 9, 9, 0, 1, 2 ]), gl.STATIC_DRAW);
  const drawn = draw => {
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(places.get('u_float'), 42);
    draw();
    const pixel = new Float32Array(4), e = error();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, pixel);
    return [ pixel[0], e ];
  };
  check('drawElements', drawn(() => gl.drawElements(gl.TRIANGLES, 3, gl.UNSIGNED_SHORT, 6)), [ 42, 'NO_ERROR' ]);
  check('drawElements of none', drawn(() => gl.drawElements(gl.TRIANGLES, 0, gl.UNSIGNED_SHORT, 0)), [ 0, 'NO_ERROR' ]);
  check('drawElements of -1', drawn(() => gl.drawElements(gl.TRIANGLES, -1, gl.UNSIGNED_SHORT, 0)), [ 0, 'INVALID_VALUE' ]);
  check('drawElements of a mode there is not', drawn(() => gl.drawElements(99, 3, gl.UNSIGNED_SHORT, 0)), [ 0, 'INVALID_ENUM' ]);
  check('drawElementsInstanced', drawn(() => gl.drawElementsInstanced(gl.TRIANGLES, 3, gl.UNSIGNED_SHORT, 6, 2)), [ 42, 'NO_ERROR' ]);
  check('drawArrays of -1', drawn(() => gl.drawArrays(gl.TRIANGLES, 0, -1)), [ 0, 'INVALID_VALUE' ]);
  gl.enable(99);
  gl.uniform1fv(places.get('u_float'), new Float32Array(0));
  check('an error is told once', [ error() !== 'NO_ERROR', [ 1, 2, 3 ].map(error).at(-1) ], [ true, 'NO_ERROR' ]);
}

// one array filled again for each call: every call is of what it held then
{
  const v4 = new Float32Array(4), m4 = new Float32Array(16), a = [], b = [];
  gl.enable(gl.SCISSOR_TEST);
  const at = spots.get('u_vec4').at, to = spots.get('u_mat4x4').at;
  for (let i = 0; i < 200; i++) {
    v4.fill(i);
    m4.fill(-i);
    gl.uniform4fv(places.get('u_vec4'), v4);
    gl.uniformMatrix4fv(places.get('u_mat4x4'), false, m4);
    v4.fill(-1);
    m4.fill(-1);
    gl.scissor(at, 0, 1, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.scissor(to, 0, 1, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (i % 50 !== 49) continue;
    const pixels = new Float32Array(width * 4);
    gl.readPixels(0, 0, width, 1, gl.RGBA, gl.FLOAT, pixels);
    a.push(pixels[at * 4]);
    b.push(pixels[to * 4]);
  }
  gl.disable(gl.SCISSOR_TEST);
  check('arrays filled again after each call', [ a, b, error() ], [ [ 49, 99, 149, 199 ], [ -49, -99, -149, -199 ], 'NO_ERROR' ]);
}

// more commands, and larger copies, than a ring of 16 MB holds: adding up in a buffer what each one brought
{
  const sums = gl.createBuffer(), size = 1 << 16, l = places.get('u_mat4x4'), m = new Float32Array(16);
  gl.bindBuffer(gl.ARRAY_BUFFER, sums);
  gl.bufferData(gl.ARRAY_BUFFER, size * 4, gl.DYNAMIC_DRAW);
  // copies of every length from 4 bytes up, each at its own place, between uniforms
  const all = new Uint32Array(size).map((_, i) => i * 7 + 1);
  let put = 0, step = 1;
  while (put < size) {
    const n = Math.min(step, size - put);
    gl.bufferSubData(gl.ARRAY_BUFFER, put * 4, all, put, n);
    m[5] = put;
    gl.uniformMatrix4fv(l, false, m);
    put += n;
    step = step * 3 + 1 > 9000 ? 1 : step * 3 + 1;
  }
  const back = new Uint32Array(size);
  gl.getBufferSubData(gl.ARRAY_BUFFER, 0, back);
  check('copies of many lengths between uniforms', [ back.findIndex((x, i) => x !== all[i]), read('u_mat4x4')[5], error() ], [ -1, m[5], 'NO_ERROR' ]);
  for (let i = 0; i < 260000; i++) {
    m[0] = i;
    m[15] = -i;
    gl.uniformMatrix4fv(l, false, m);
  }
  const last = read('u_mat4x4');
  check('260,000 matrices', [ last[0], last[15], error() ], [ 259999, -259999, 'NO_ERROR' ]);
  const big = new Uint32Array(3 << 18);
  gl.bufferData(gl.ARRAY_BUFFER, big.byteLength, gl.DYNAMIC_DRAW);
  for (let i = 0; i < 24; i++) {
    big.fill(i + 1);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, big);
    big.fill(0);
    if (i % 3 === 0) gl.uniform1f(places.get('u_float'), i);
  }
  const end = new Uint32Array(big.length);
  gl.getBufferSubData(gl.ARRAY_BUFFER, 0, end);
  check('24 copies of 3 MB', [ end.every(x => x === 24), read('u_float')[0], error() ], [ true, 21, 'NO_ERROR' ]);
}

// frames: what was drawn in one is there in the next
{
  const seen = [];
  await new Promise(resolve => {
    let frames = 0;
    const frame = () => {
      seen.push(read('u_vec4')[0]);
      gl.uniform4f(places.get('u_vec4'), ++frames, 0, 0, 0);
      if (frames < 8) requestAnimationFrame(frame); else resolve();
    };
    gl.uniform4f(places.get('u_vec4'), 0, 0, 0, 0);
    requestAnimationFrame(frame);
  });
  check('8 frames', [ seen, error() ], [ [ 0, 1, 2, 3, 4, 5, 6, 7 ], 'NO_ERROR' ]);
}

console.log(`webgl-calls: ${count} checks, ${failed} failed`);
globalThis.process?.exit(failed ? 1 : 0);
