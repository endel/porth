// WebGPU's calls, each checked by what it left in memory: buffers, compute, textures, every kind of draw, bundles, queries
// and error scopes. What a queue of calls can get wrong too: data changed right after the call that reads it, copies too
// large for the ring, more than the ring holds, things destroyed while in use, and answers awaited outside a frame.
//
//   porth build examples/checks/webgpu.js -o out
//   PORTH_ALWAYS_RENDER=1 ./out/webgpu && PORTH_ALWAYS_RENDER=1 PORTH_GPU_THREAD=0 ./out/webgpu
// prints a line a check and exits 1 if one failed (PORTH_ALWAYS_RENDER: a covered window gets no frames, and the last
// check waits for some). It runs in a browser too, the lines in its console.
let failed = 0, count = 0;
const check = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want), ok = a === b;
  count++;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: got ${a}, want ${b}`}`);
};

const adapter = await navigator.gpu.requestAdapter();
const timed = adapter.features.has('timestamp-query');
const device = await adapter.requestDevice({ requiredFeatures: timed ? [ 'timestamp-query' ] : [] });
const { queue } = device;
let uncaptured = 0;
device.addEventListener('uncapturederror', event => { uncaptured++; console.log(`uncaptured: ${event.error.message}`); });
const B = GPUBufferUsage, T = GPUTextureUsage;

const encode = fn => { const encoder = device.createCommandEncoder(); fn(encoder); queue.submit([ encoder.finish() ]); };
// a buffer's bytes, through a copy that can be mapped
const bytesOf = async (buffer, offset = 0, size = buffer.size - offset) => {
  const to = device.createBuffer({ size, usage: B.MAP_READ | B.COPY_DST });
  encode(encoder => encoder.copyBufferToBuffer(buffer, offset, to, 0, size));
  await to.mapAsync(GPUMapMode.READ);
  const copy = to.getMappedRange().slice(0);
  to.unmap();
  to.destroy();
  return copy;
};
const floats = async (buffer, offset, size) => Array.from(new Float32Array(await bytesOf(buffer, offset, size)));
const ints = async (buffer, offset, size) => Array.from(new Uint32Array(await bytesOf(buffer, offset, size)));
// pixels of a texture at [x, y], as [r, g, b, a]
const pixelsOf = async (texture, places, layer = 0) => {
  const row = Math.ceil(texture.width * 4 / 256) * 256, to = device.createBuffer({ size: row * texture.height, usage: B.COPY_SRC | B.COPY_DST });
  encode(encoder => encoder.copyTextureToBuffer({ texture, origin: [ 0, 0, layer ] }, { buffer: to, bytesPerRow: row }, [ texture.width, texture.height ]));
  const bytes = new Uint8Array(await bytesOf(to));
  to.destroy();
  return places.map(([ x, y ]) => Array.from(bytes.subarray(y * row + x * 4, y * row + x * 4 + 4)));
};

// --- answers awaited before any frame was drawn

{
  const start = performance.now();
  for (let i = 0; i < 5; i++) await queue.onSubmittedWorkDone();
  const took = performance.now() - start;
  check('five waits for the queue outside a frame take under a second', took < 1000, true);
}

// --- buffers

const usage = B.STORAGE | B.COPY_SRC | B.COPY_DST;
{
  // one array filled again for each call: every write is of what it held then
  const to = device.createBuffer({ size: 64 * 16, usage }), one = new Float32Array(4);
  for (let i = 0; i < 64; i++) { one.fill(i + 1); queue.writeBuffer(to, i * 16, one); }
  one.fill(-1);
  const got = await floats(to);
  check('64 writes from one array', got.filter((v, i) => v !== (i >> 2) + 1).length, 0);
  queue.writeBuffer(to, 0, new Float32Array([ 9, 8, 7, 6, 5 ]), 1, 3);
  check('a write of part of an array', await floats(to, 0, 16), [ 8, 7, 6, 1 ]);
  queue.writeBuffer(to, 4, new Uint8Array(new Float32Array([ 0.5, 0.25 ]).buffer).buffer, 4, 4);
  check('a write of part of an ArrayBuffer', await floats(to, 0, 16), [ 8, 0.25, 6, 1 ]);
  encode(encoder => { encoder.clearBuffer(to, 4, 8); });
  check('clearBuffer', await floats(to, 0, 16), [ 8, 0, 0, 1 ]);
  encode(encoder => { encoder.clearBuffer(to); });
  check('clearBuffer of all of it', (await floats(to)).every(v => v === 0), true);
  to.destroy();
}
{
  // larger than a copy the ring takes, and changed as soon as the call is back
  const n = 3 * 262144, big = new Uint32Array(n), to = device.createBuffer({ size: n * 4, usage });
  for (let i = 0; i < n; i++) big[i] = i * 7;
  queue.writeBuffer(to, 0, big);
  big.fill(0);
  const got = new Uint32Array(await bytesOf(to));
  let wrong = 0;
  for (let i = 0; i < n; i++) if (got[i] !== i * 7) wrong++;
  check('a write of 3 MB', wrong, 0);
  to.destroy();
}
{
  // 96 MB before anything is waited for: the ring goes round, and the page waits for room in it
  const n = 262144, some = new Uint32Array(n), to = device.createBuffer({ size: n * 4, usage }), marks = device.createBuffer({ size: 96 * 4, usage });
  for (let i = 0; i < 96; i++) {
    some[0] = some[n - 1] = i + 100;
    queue.writeBuffer(to, 0, some);
    encode(encoder => encoder.copyBufferToBuffer(to, (i & 1) * (n - 1) * 4, marks, i * 4, 4));
  }
  check('96 writes of 1 MB, each seen by the copy after it', (await ints(marks)).filter((v, i) => v !== i + 100).length, 0);
  to.destroy();
  marks.destroy();
}
{
  const made = device.createBuffer({ size: 32, usage: B.COPY_SRC, mappedAtCreation: true });
  new Float32Array(made.getMappedRange(0, 16)).set([ 1, 2, 3, 4 ]);
  new Float32Array(made.getMappedRange(16, 16)).set([ 5, 6, 7, 8 ]);
  check('mapState of a buffer mapped at creation', made.mapState, 'mapped');
  made.unmap();
  check('mappedAtCreation', await floats(made), [ 1, 2, 3, 4, 5, 6, 7, 8 ]);
  const up = device.createBuffer({ size: 16, usage: B.MAP_WRITE | B.COPY_SRC });
  for (const base of [ 10, 20 ]) {
    const mapping = up.mapAsync(GPUMapMode.WRITE);
    check('mapState while waiting', up.mapState, 'pending');
    await mapping;
    new Float32Array(up.getMappedRange()).set([ base, base + 1, base + 2, base + 3 ]);
    up.unmap();
    check(`mapped to write, ${base}`, await floats(up), [ base, base + 1, base + 2, base + 3 ]);
  }
  made.destroy();
  up.destroy();
}

// --- compute

{
  const module = device.createShaderModule({ code: `
override scale: u32 = 1;
struct Params { add: u32, step: u32 }
@group(0) @binding(0) var<storage, read_write> out: array<u32>;
@group(0) @binding(1) var<uniform> params: Params;
@compute @workgroup_size(8) fn main(@builtin(global_invocation_id) id: vec3u) { out[id.x] = id.x * params.step * scale + params.add; }
@compute @workgroup_size(1) fn twice(@builtin(global_invocation_id) id: vec3u) { out[id.x] = out[id.x] * 2; }` });
  const layout = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { hasDynamicOffset: true, minBindingSize: 8 } },
  ] });
  const shared = device.createPipelineLayout({ bindGroupLayouts: [ layout ] });
  const main = device.createComputePipeline({ layout: shared, compute: { module, entryPoint: 'main', constants: { scale: 3 } } });
  const twice = await device.createComputePipelineAsync({ layout: shared, compute: { module, entryPoint: 'twice' } });
  const out = device.createBuffer({ size: 64 * 4, usage }), params = device.createBuffer({ size: 1024, usage: B.UNIFORM | B.COPY_DST });
  const group = device.createBindGroup({ layout, entries: [ { binding: 0, resource: { buffer: out } }, { binding: 1, resource: { buffer: params, size: 8 } } ] });
  for (let i = 0; i < 4; i++) queue.writeBuffer(params, i * 256, new Uint32Array([ i * 1000, i + 1 ]));
  const offsets = new Uint32Array([ 99, 256, 99 ]);
  encode(encoder => {
    const pass = encoder.beginComputePass();
    pass.setPipeline(main);
    pass.setBindGroup(0, group, offsets, 1, 1);
    offsets.fill(0);
    pass.dispatchWorkgroups(8);
    pass.end();
  });
  check('compute, with an override and a dynamic offset', (await ints(out)).filter((v, i) => v !== i * 6 + 1000).length, 0);
  const indirect = device.createBuffer({ size: 16, usage: B.INDIRECT | B.COPY_DST });
  queue.writeBuffer(indirect, 4, new Uint32Array([ 3, 1, 1 ]));
  encode(encoder => {
    const pass = encoder.beginComputePass();
    pass.setPipeline(twice);
    pass.setBindGroup(0, group, [ 0 ]);
    pass.dispatchWorkgroupsIndirect(indirect, 4);
    pass.end();
  });
  check('dispatchWorkgroupsIndirect', await ints(out, 0, 20), [ 2000, 2012, 2024, 1018, 1024 ]);
  // many small submissions, the groups they bind dropped at once
  const auto = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: `
@group(0) @binding(0) var<storage, read_write> sum: array<u32>;
@group(0) @binding(1) var<uniform> add: u32;
@compute @workgroup_size(1) fn main() { sum[0] += add; }` }), entryPoint: 'main' } });
  queue.writeBuffer(out, 0, new Uint32Array(64));
  for (let i = 1; i <= 500; i++) {
    const add = device.createBuffer({ size: 4, usage: B.UNIFORM | B.COPY_DST });
    queue.writeBuffer(add, 0, new Uint32Array([ i ]));
    encode(encoder => {
      const pass = encoder.beginComputePass();
      pass.setPipeline(auto);
      pass.setBindGroup(0, device.createBindGroup({ layout: auto.getBindGroupLayout(0), entries: [ { binding: 0, resource: { buffer: out } }, { binding: 1, resource: { buffer: add } } ] }));
      pass.dispatchWorkgroups(1);
      pass.end();
    });
    add.destroy();
  }
  check('500 submissions, each with a buffer destroyed after it', (await ints(out, 0, 4))[0], 125250);
  for (const x of [ out, params, indirect ]) x.destroy();
}

// --- textures

{
  const pixels = new Uint8Array(4 * 4 * 4), one = device.createTexture({ size: [ 4, 4, 2 ], format: 'rgba8unorm', usage: T.COPY_SRC | T.COPY_DST });
  for (const layer of [ 0, 1 ]) {
    for (let i = 0; i < 16; i++) pixels.set([ i * 10, layer * 100, 7, 255 ], i * 4);
    queue.writeTexture({ texture: one, origin: [ 0, 0, layer ] }, pixels, { bytesPerRow: 16 }, [ 4, 4 ]);
  }
  pixels.fill(0);
  check('writeTexture', await pixelsOf(one, [ [ 0, 0 ], [ 3, 0 ], [ 1, 2 ] ]), [ [ 0, 0, 7, 255 ], [ 30, 0, 7, 255 ], [ 90, 0, 7, 255 ] ]);
  check('writeTexture to a layer', await pixelsOf(one, [ [ 3, 3 ] ], 1), [ [ 150, 100, 7, 255 ] ]);
  const two = device.createTexture({ size: [ 4, 4 ], format: 'rgba8unorm', usage: T.COPY_SRC | T.COPY_DST });
  encode(encoder => encoder.copyTextureToTexture({ texture: one, origin: { x: 2, y: 2, z: 1 } }, { texture: two, origin: [ 0, 1 ] }, [ 2, 2 ]));
  check('copyTextureToTexture', await pixelsOf(two, [ [ 0, 0 ], [ 0, 1 ], [ 1, 2 ] ]), [ [ 0, 0, 0, 0 ], [ 100, 100, 7, 255 ], [ 150, 100, 7, 255 ] ]);
  const from = device.createBuffer({ size: 512, usage: B.COPY_SRC | B.COPY_DST });
  queue.writeBuffer(from, 256, new Uint8Array([ 1, 2, 3, 4, 5, 6, 7, 8 ]));
  encode(encoder => encoder.copyBufferToTexture({ buffer: from, offset: 0, bytesPerRow: 256 }, { texture: two, origin: [ 2, 0 ] }, [ 2, 2 ]));
  check('copyBufferToTexture', await pixelsOf(two, [ [ 2, 0 ], [ 2, 1 ], [ 3, 1 ] ]), [ [ 0, 0, 0, 0 ], [ 1, 2, 3, 4 ], [ 5, 6, 7, 8 ] ]);
  const image = new ImageData(2, 2);
  image.data.set([ 10, 0, 0, 255, 20, 0, 0, 255, 30, 0, 0, 255, 40, 0, 0, 255 ]);
  const drawn = device.createTexture({ size: [ 2, 2 ], format: 'rgba8unorm', usage: T.COPY_SRC | T.COPY_DST | T.RENDER_ATTACHMENT });
  queue.copyExternalImageToTexture({ source: image, flipY: true }, { texture: drawn }, [ 2, 2 ]);
  image.data.fill(0);
  check('copyExternalImageToTexture, flipped', await pixelsOf(drawn, [ [ 0, 0 ], [ 1, 1 ] ]), [ [ 30, 0, 0, 255 ], [ 20, 0, 0, 255 ] ]);
  for (const x of [ one, two, from, drawn ]) x.destroy();
}

// --- draws: into 16 x 16 pixels, each a quad of the four (left or right, top or bottom)

const module = device.createShaderModule({ code: `
struct U { colour: vec4f }
@group(0) @binding(0) var<uniform> u: U;
struct Out { @builtin(position) at: vec4f, @location(0) colour: vec4f }
@vertex fn vs(@location(0) corner: vec2f, @location(1) place: vec2f, @location(2) tint: vec4f) -> Out { return Out(vec4f(corner + place, 0.5, 1), tint * u.colour); }
@fragment fn fs(in: Out) -> @location(0) vec4f { return in.colour; }
struct Both { @location(0) a: vec4f, @location(1) b: vec4f }
@fragment fn two(in: Out) -> Both { return Both(in.colour, vec4f(1) - in.colour); }` });
const layout = device.createBindGroupLayout({ entries: [ { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { hasDynamicOffset: true, minBindingSize: 16 } } ] });
const buffers = [ { arrayStride: 8, attributes: [ { shaderLocation: 0, offset: 0, format: 'float32x2' } ] },
  { arrayStride: 24, stepMode: 'instance', attributes: [ { shaderLocation: 1, offset: 0, format: 'float32x2' }, { shaderLocation: 2, offset: 8, format: 'float32x4' } ] } ];
const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [ layout ] });
const pipelineOf = (more = {}, target = {}, entry = 'fs', targets = [ { format: 'rgba8unorm', ...target } ]) => ({ layout: pipelineLayout, vertex: { module, entryPoint: 'vs', buffers }, fragment: { module, entryPoint: entry, targets }, ...more });
const plain = device.createRenderPipeline(pipelineOf());
const upload = (data, usage) => { const to = device.createBuffer({ size: data.byteLength, usage: usage | B.COPY_DST }); queue.writeBuffer(to, 0, data); return to; };
// a quad of size 1 from the lower left; four instances, one a quarter: left bottom red, right bottom green, left top blue, right top white
const corners = upload(new Float32Array([ 0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1, 0, 0, 1, 0, 0, 1, 1, 1 ]), B.VERTEX);
const places = upload(new Float32Array([ -1, -1, 1, 0, 0, 1, 0, -1, 0, 1, 0, 1, -1, 0, 0, 0, 1, 1, 0, 0, 1, 1, 1, 1 ]), B.VERTEX);
const index = upload(new Uint16Array([ 0, 1, 2, 2, 1, 3, 0, 0 ]), B.INDEX);
// at 4, two instances of 6 vertices; at 20, three of 6 indices, from vertex 6 on
const args = upload(new Uint32Array([ 0, 6, 2, 0, 0, 6, 3, 0, 6, 0 ]), B.INDIRECT);
const colours = upload(new Float32Array(192), B.UNIFORM);
queue.writeBuffer(colours, 0, new Float32Array([ 1, 1, 1, 1 ]));
queue.writeBuffer(colours, 256, new Float32Array([ 0.4, 0.4, 0.4, 1 ]));
const group = device.createBindGroup({ layout, entries: [ { binding: 0, resource: { buffer: colours, size: 16 } } ] });
const target = (more = {}) => device.createTexture({ size: [ 16, 16 ], format: 'rgba8unorm', usage: T.RENDER_ATTACHMENT | T.COPY_SRC, ...more });
const LB = [ 3, 12 ], RB = [ 12, 12 ], LT = [ 3, 3 ], RT = [ 12, 3 ], QUARTERS = [ LB, RB, LT, RT ];
const RED = [ 255, 0, 0, 255 ], GREEN = [ 0, 255, 0, 255 ], BLUE = [ 0, 0, 255, 255 ], WHITE = [ 255, 255, 255, 255 ], NONE = [ 0, 0, 0, 0 ];
const clear = (texture, more = {}) => ({ view: texture.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [ 0, 0, 0, 0 ], ...more });
const setUp = (pass, pipeline = plain, offset = 0) => {
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group, [ offset ]);
  pass.setVertexBuffer(0, corners);
  pass.setVertexBuffer(1, places);
  pass.setIndexBuffer(index, 'uint16', 0, 12);
};
const draws = [
  [ 'draw', pass => pass.draw(6, 4), [ RED, GREEN, BLUE, WHITE ] ],
  [ 'draw from a first vertex and instance', pass => pass.draw(3, 1, 3, 2), [ NONE, NONE, BLUE, NONE ], [ 6, 1 ] ],
  [ 'drawIndexed', pass => pass.drawIndexed(6, 1, 0, 6, 3), [ NONE, NONE, NONE, WHITE ] ],
  [ 'drawIndirect', pass => pass.drawIndirect(args, 4), [ RED, GREEN, NONE, NONE ] ],
  [ 'drawIndexedIndirect', pass => pass.drawIndexedIndirect(args, 20), [ RED, GREEN, BLUE, NONE ] ],
];
for (const [ name, draw, want, at ] of draws) {
  const to = target();
  encode(encoder => {
    const pass = encoder.beginRenderPass({ colorAttachments: [ clear(to) ] });
    setUp(pass);
    draw(pass);
    pass.end();
  });
  check(name, await pixelsOf(to, at ? [ LB, RB, at, RT ] : QUARTERS), want);
  const bundled = target();
  encode(encoder => {
    const bundle = device.createRenderBundleEncoder({ colorFormats: [ 'rgba8unorm' ] });
    setUp(bundle);
    draw(bundle);
    const pass = encoder.beginRenderPass({ colorAttachments: [ clear(bundled) ] });
    pass.executeBundles([ bundle.finish() ]);
    pass.end();
  });
  check(`${name}, in a bundle`, await pixelsOf(bundled, at ? [ LB, RB, at, RT ] : QUARTERS), want);
  to.destroy();
  bundled.destroy();
}
{
  // one array of offsets for every draw, changed between them, and a scissor and a viewport
  const to = target(), offset = new Uint32Array(1);
  encode(encoder => {
    const pass = encoder.beginRenderPass({ colorAttachments: [ clear(to, { clearValue: { r: 0, g: 0, b: 0, a: 1 } }) ] });
    setUp(pass);
    for (let i = 0; i < 4; i++) { offset[0] = (i & 1) * 256; pass.setBindGroup(0, group, offset, 0, 1); pass.draw(6, 1, 0, i); }
    offset[0] = 0;
    pass.end();
  });
  check('a dynamic offset for each draw', await pixelsOf(to, QUARTERS), [ RED, [ 0, 102, 0, 255 ], BLUE, [ 102, 102, 102, 255 ] ]);
  encode(encoder => {
    const pass = encoder.beginRenderPass({ colorAttachments: [ clear(to) ] });
    setUp(pass);
    pass.setScissorRect(0, 8, 16, 8);
    pass.draw(6, 4);
    pass.setScissorRect(0, 0, 16, 16);
    pass.setViewport(8, 0, 8, 8, 0, 1);
    pass.draw(6, 1, 0, 3);
    pass.end();
  });
  check('setScissorRect and setViewport', await pixelsOf(to, [ LB, RB, LT, [ 14, 1 ], [ 9, 1 ] ]), [ RED, GREEN, NONE, WHITE, NONE ]);
  const blended = device.createRenderPipeline(pipelineOf({}, { blend: { color: { srcFactor: 'constant', dstFactor: 'zero' }, alpha: { srcFactor: 'one', dstFactor: 'zero' } } }));
  encode(encoder => {
    const pass = encoder.beginRenderPass({ colorAttachments: [ clear(to) ] });
    setUp(pass, blended);
    pass.setBlendConstant([ 0.2, 0.4, 0.6, 1 ]);
    pass.draw(6, 4);
    pass.end();
  });
  check('setBlendConstant', await pixelsOf(to, QUARTERS), [ [ 51, 0, 0, 255 ], [ 0, 102, 0, 255 ], [ 0, 0, 153, 255 ], [ 51, 102, 153, 255 ] ]);
  // the left bottom quarter writes 5 to the stencil: what is drawn next must find it there
  const depth = target({ format: 'depth24plus-stencil8', usage: T.RENDER_ATTACHMENT }), face = { compare: 'always', passOp: 'replace' }, same = { compare: 'equal' };
  const mark = device.createRenderPipeline(pipelineOf({ depthStencil: { format: 'depth24plus-stencil8', depthWriteEnabled: true, depthCompare: 'less', stencilFront: face, stencilBack: face } }));
  const inside = device.createRenderPipeline(pipelineOf({ depthStencil: { format: 'depth24plus-stencil8', depthWriteEnabled: false, depthCompare: 'always', stencilFront: same, stencilBack: same } }));
  encode(encoder => {
    const pass = encoder.beginRenderPass({ colorAttachments: [ clear(to) ],
      depthStencilAttachment: { view: depth.createView(), depthLoadOp: 'clear', depthStoreOp: 'discard', depthClearValue: 1, stencilLoadOp: 'clear', stencilStoreOp: 'discard', stencilClearValue: 0 } });
    setUp(pass, mark);
    pass.setStencilReference(5);
    pass.draw(6, 1, 0, 0);
    setUp(pass, inside, 256);
    pass.draw(6, 4);
    pass.end();
  });
  check('setStencilReference', await pixelsOf(to, QUARTERS), [ [ 102, 0, 0, 255 ], NONE, NONE, NONE ]);
  to.destroy();
  depth.destroy();
}
{
  const many = target({ sampleCount: 4, usage: T.RENDER_ATTACHMENT }), to = target();
  const smooth = await device.createRenderPipelineAsync(pipelineOf({ multisample: { count: 4 } }));
  encode(encoder => {
    const pass = encoder.beginRenderPass({ colorAttachments: [ clear(many, { resolveTarget: to.createView(), storeOp: 'discard' }) ] });
    setUp(pass, smooth);
    pass.draw(6, 4);
    pass.end();
  });
  check('4 samples, resolved', await pixelsOf(to, QUARTERS), [ RED, GREEN, BLUE, WHITE ]);
  const other = target(), two = device.createRenderPipeline(pipelineOf({}, {}, 'two', [ { format: 'rgba8unorm' }, { format: 'rgba8unorm' } ]));
  encode(encoder => {
    const pass = encoder.beginRenderPass({ colorAttachments: [ clear(to), clear(other) ] });
    setUp(pass, two);
    pass.draw(6, 4);
    pass.end();
  });
  check('two targets, the first', await pixelsOf(to, QUARTERS), [ RED, GREEN, BLUE, WHITE ]);
  check('two targets, the second', await pixelsOf(other, QUARTERS), [ [ 0, 255, 255, 0 ], [ 255, 0, 255, 0 ], [ 255, 255, 0, 0 ], NONE ]);
  for (const x of [ many, to, other ]) x.destroy();
}

// --- queries

{
  const set = device.createQuerySet({ type: 'occlusion', count: 3 }), to = target(), out = device.createBuffer({ size: 256, usage: B.QUERY_RESOLVE | B.COPY_SRC });
  encode(encoder => {
    const pass = encoder.beginRenderPass({ colorAttachments: [ clear(to) ], occlusionQuerySet: set });
    setUp(pass);
    pass.beginOcclusionQuery(0);
    pass.draw(6, 1, 0, 0);
    pass.endOcclusionQuery();
    pass.beginOcclusionQuery(1);
    pass.endOcclusionQuery();
    pass.setScissorRect(8, 0, 8, 8);
    pass.beginOcclusionQuery(2);
    pass.draw(6, 1, 0, 0);
    pass.endOcclusionQuery();
    pass.end();
    encoder.resolveQuerySet(set, 0, 3, out, 0);
  });
  set.destroy();
  const got = await ints(out, 0, 24);
  check('occlusion queries: drawn, nothing drawn, all cut off', [ got[0] > 0, got[2], got[4] ], [ true, 0, 0 ]);
  if (timed) {
    const times = device.createQuerySet({ type: 'timestamp', count: 2 });
    encode(encoder => {
      const pass = encoder.beginRenderPass({ colorAttachments: [ clear(to) ], timestampWrites: { querySet: times, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } });
      setUp(pass);
      pass.draw(6, 4);
      pass.end();
      encoder.resolveQuerySet(times, 0, 2, out, 0);
    });
    const [ low, high, low2, high2 ] = await ints(out, 0, 16);
    check('timestamps of a pass, in order', high2 * 2 ** 32 + low2 >= high * 2 ** 32 + low && low2 > 0, true);
    times.destroy();
  }
  to.destroy();
  out.destroy();
}

// --- error scopes: a release build checks nothing unless PORTH_GPU_VALIDATE=1

{
  device.pushErrorScope('validation');
  const bad = device.createBuffer({ size: 4, usage: B.MAP_READ | B.MAP_WRITE });
  const first = device.popErrorScope();
  device.pushErrorScope('validation');
  device.createBuffer({ size: 4, usage: B.COPY_DST }).destroy();
  const second = device.popErrorScope(), errors = await Promise.all([ first, second ]);
  if (errors[0] === null) console.log('skip the error scopes: this build does not validate');
  else {
    check('an error scope has the error made in it', errors[0] instanceof GPUValidationError, true);
    check('the scope after it has none', errors[1], null);
    let name = '';
    try { await device.popErrorScope(); } catch (error) { name = error.name; }
    check('popping no scope rejects', name, 'OperationError');
  }
  bad.destroy();
}
check('errors no scope took', uncaptured, 0);

// --- frames: a canvas drawn to between waits, its size changed on the way

const canvas = document.createElement('canvas'), format = navigator.gpu.getPreferredCanvasFormat();
document.body.style.cssText = 'margin:0;background:#204060';
canvas.width = 320;
canvas.height = 200;
document.body.appendChild(canvas);
const context = canvas.getContext('webgpu');
context.configure({ device, format, alphaMode: 'premultiplied', usage: T.RENDER_ATTACHMENT | T.COPY_SRC });
const shown = device.createRenderPipeline(pipelineOf({}, { format }));
let frames = 0, sizes = 0;
await new Promise(resolve => {
  const frame = async () => {
    if (frames === 10) { canvas.width = 256; canvas.height = 160; }
    const texture = context.getCurrentTexture();
    if (texture.width === canvas.width && texture.height === canvas.height) sizes++;
    encode(encoder => {
      const pass = encoder.beginRenderPass({ colorAttachments: [ clear(texture) ] });
      setUp(pass, shown);
      pass.draw(6, 3);
      pass.end();
    });
    if (frames % 5 === 0) await queue.onSubmittedWorkDone();
    if (++frames < 30) requestAnimationFrame(frame);
    else resolve();
  };
  requestAnimationFrame(frame);
});
check('30 frames, each the size of the canvas', sizes, 30);

console.log(`webgpu: ${count} checks, ${failed} failed`);
// drawn on for a picture of the last frame (PORTH_DUMP)
if (!globalThis.process?.env.PORTH_DUMP) globalThis.process?.exit(failed ? 1 : 0);
const again = () => {
  encode(encoder => {
    const pass = encoder.beginRenderPass({ colorAttachments: [ clear(context.getCurrentTexture()) ] });
    setUp(pass, shown);
    pass.draw(6, 3);
    pass.end();
  });
  requestAnimationFrame(again);
};
requestAnimationFrame(again);
