// raw WebGPU: COUNT draws a frame, each with its own bind group offset
const COUNT = Number(new URLSearchParams(location.search).get('count') ?? 20000);
const canvas = document.createElement('canvas');
canvas.width = innerWidth * devicePixelRatio;
canvas.height = innerHeight * devicePixelRatio;
document.body.appendChild(canvas);
const adapter = await navigator.gpu.requestAdapter();
const device = await adapter.requestDevice();
const context = canvas.getContext('webgpu');
const format = navigator.gpu.getPreferredCanvasFormat();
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
const pipeline = device.createRenderPipeline({
  layout: device.createPipelineLayout({ bindGroupLayouts: [ layout ] }),
  vertex: { module: shader }, fragment: { module: shader, targets: [ { format } ] },
});
const STRIDE = 256, data = new Float32Array(COUNT * STRIDE / 4);
const buffer = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
const group = device.createBindGroup({ layout, entries: [ { binding: 0, resource: { buffer, size: 16 } } ] });
const offsets = new Uint32Array(1);
const frame = time => {
  for (let i = 0; i < COUNT; i++) {
    const at = i * 64, a = i * 0.618 + time / 3000;
    data[at] = Math.cos(a) * (i / COUNT);
    data[at + 1] = Math.sin(a) * (i / COUNT);
    data[at + 2] = 0.01;
    data[at + 3] = i / COUNT;
  }
  device.queue.writeBuffer(buffer, 0, data);
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginRenderPass({ colorAttachments: [ { view: context.getCurrentTexture().createView(), clearValue: [ 0, 0, 0, 1 ], loadOp: 'clear', storeOp: 'store' } ] });
  pass.setPipeline(pipeline);
  for (let i = 0; i < COUNT; i++) {
    offsets[0] = i * STRIDE;
    pass.setBindGroup(0, group, offsets, 0, 1);
    pass.draw(3);
  }
  pass.end();
  device.queue.submit([ encoder.finish() ]);
  requestAnimationFrame(frame);
};
requestAnimationFrame(frame);
