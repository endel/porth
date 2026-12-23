// WebGPU calls as a renderer makes them. Each run waits for the queue to drain, so work a browser hands to
// another process is counted too

const canvas = document.createElement('canvas');
canvas.width = 256;
canvas.height = 256;
document.body.appendChild(canvas);
const adapter = await navigator.gpu.requestAdapter(), device = await adapter.requestDevice();
const context = canvas.getContext('webgpu'), format = navigator.gpu.getPreferredCanvasFormat();
context.configure({ device, format });

const shader = device.createShaderModule({ code: `
struct U { offset: vec2f, scale: f32, hue: f32 }
@group(0) @binding(0) var<uniform> u: U;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(0, 1), vec2f(-1, -1), vec2f(1, -1));
  return vec4f(p[i] * u.scale + u.offset, 0, 1);
}
@fragment fn fs() -> @location(0) vec4f { return vec4f(u.hue, 1 - u.hue, 0.5, 1); }` });
const layout = device.createBindGroupLayout({ entries: [ { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { hasDynamicOffset: true, minBindingSize: 16 } } ] });
const pipeline = device.createRenderPipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [ layout ] }), vertex: { module: shader }, fragment: { module: shader, targets: [ { format } ] } });
const uniforms = device.createBuffer({ size: 256 * 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
const group = device.createBindGroup({ layout, entries: [ { binding: 0, resource: { buffer: uniforms, size: 16 } } ] });
const target = device.createTexture({ size: [ 256, 256 ], format, usage: GPUTextureUsage.RENDER_ATTACHMENT }), targetView = target.createView();
const texture = device.createTexture({ size: [ 64, 64 ], format: 'rgba8unorm', usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING });
const small = new Float32Array(4), big = new Float32Array(16384), pixels = new Uint8Array(64 * 64 * 4), offsets = new Uint32Array(1);
const bigBuffer = device.createBuffer({ size: big.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
const attachment = { colorAttachments: [ { view: targetView, clearValue: [ 0, 0, 0, 1 ], loadOp: 'clear', storeOp: 'store' } ] };

// the harness's bench, with a wait for the queue inside the timed part
const results = [];
const bench = async (name, fn) => {
  try {
    let n = 1, elapsed = 0;
    fn(16);
    const timed = async count => { const start = performance.now(); fn(count); await device.queue.onSubmittedWorkDone(); return performance.now() - start; };
    await device.queue.onSubmittedWorkDone();
    for (;;) {
      elapsed = await timed(n);
      // one slow turn would settle on a few calls, and measure the wait for the queue
      if (elapsed >= 60) elapsed = Math.min(elapsed, await timed(n));
      if (elapsed >= 60 || n >= 1e8) break;
      n = elapsed < 2 ? n * 8 : Math.ceil(n * 80 / elapsed);
    }
    let best = elapsed;
    for (let i = 0; i < 5; i++) { const took = await timed(n); if (took < best) best = took; }
    results.push({ name, ns: best * 1e6 / n, n });
  } catch (err) {
    results.push({ name, error: String(err && err.message || err) });
  }
};
const inPass = draw => count => {
  // passes of at most 20000 draws
  for (let done = 0; done < count; done += 20000) {
    const encoder = device.createCommandEncoder(), pass = encoder.beginRenderPass(attachment), batch = Math.min(20000, count - done);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group, offsets, 0, 1);
    draw(pass, batch);
    pass.end();
    device.queue.submit([ encoder.finish() ]);
  }
};

await bench('draw, one small triangle', inPass((pass, n) => { for (let i = 0; i < n; i++) pass.draw(3); }));
await bench('setBindGroup with an offset, and draw', inPass((pass, n) => { for (let i = 0; i < n; i++) { offsets[0] = (i & 63) * 256; pass.setBindGroup(0, group, offsets, 0, 1); pass.draw(3); } }));
await bench('setPipeline', inPass((pass, n) => { for (let i = 0; i < n; i++) pass.setPipeline(pipeline); }));
await bench('setViewport and setScissorRect', inPass((pass, n) => { for (let i = 0; i < n; i++) { pass.setViewport(0, 0, 128 + (i & 63), 128, 0, 1); pass.setScissorRect(0, 0, 128, 128 + (i & 63)); } }));
await bench('setVertexBuffer', inPass((pass, n) => { for (let i = 0; i < n; i++) pass.setVertexBuffer(0, bigBuffer); }));
await bench('writeBuffer, 16 bytes', n => { for (let i = 0; i < n; i++) device.queue.writeBuffer(uniforms, (i & 63) * 256, small); });
await bench('writeBuffer, 64 KB', n => { for (let i = 0; i < n; i++) device.queue.writeBuffer(bigBuffer, 0, big); });
await bench('writeTexture, 64x64 rgba', n => { for (let i = 0; i < n; i++) device.queue.writeTexture({ texture }, pixels, { bytesPerRow: 256 }, [ 64, 64 ]); });
await bench('render pass: begin, end, submit', n => { for (let i = 0; i < n; i++) { const encoder = device.createCommandEncoder(); encoder.beginRenderPass(attachment).end(); device.queue.submit([ encoder.finish() ]); } });
await bench('createBindGroup', n => { for (let i = 0; i < n; i++) device.createBindGroup({ layout, entries: [ { binding: 0, resource: { buffer: uniforms, size: 16 } } ] }); });
await bench('createView with a description', n => { for (let i = 0; i < n; i++) texture.createView({ baseMipLevel: 0, mipLevelCount: 1 }); });
await bench('createBuffer and destroy, 1 KB', n => { for (let i = 0; i < n; i++) device.createBuffer({ size: 1024, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }).destroy(); });

const payload = JSON.stringify({ suite: 'webgpu', results });
if (globalThis.process !== undefined) {
  console.error(`BENCH ${payload}`);
  process.exit(0);
}
await fetch('/__result', { method: 'POST', body: payload });
