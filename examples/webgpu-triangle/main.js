// one triangle through the raw WebGPU API: no library between the page and the GPU
const canvas = document.createElement('canvas');
canvas.width = innerWidth * devicePixelRatio;
canvas.height = innerHeight * devicePixelRatio;
document.body.appendChild(canvas);

const adapter = await navigator.gpu.requestAdapter();
if (!adapter) throw new Error('no WebGPU adapter');
const device = await adapter.requestDevice();
const context = canvas.getContext('webgpu');
const format = navigator.gpu.getPreferredCanvasFormat();
context.configure({ device, format, alphaMode: 'opaque' });

const shader = device.createShaderModule({
  code: `
struct Uniforms { angle: f32, aspect: f32 }
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct Out {
  @builtin(position) position: vec4f,
  @location(0) color: vec3f,
}

@vertex fn vertex(@location(0) position: vec2f, @location(1) color: vec3f) -> Out {
  let c = cos(uniforms.angle);
  let s = sin(uniforms.angle);
  var out: Out;
  out.position = vec4f((position.x * c - position.y * s) / uniforms.aspect, position.x * s + position.y * c, 0, 1);
  out.color = color;
  return out;
}

@fragment fn fragment(in: Out) -> @location(0) vec4f {
  return vec4f(in.color, 1);
}`,
});

const vertices = new Float32Array([
  0, 0.7, 1, 0.2, 0.2,
  -0.6, -0.5, 0.2, 1, 0.2,
  0.6, -0.5, 0.2, 0.4, 1,
]);
const vertexBuffer = device.createBuffer({ size: vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
device.queue.writeBuffer(vertexBuffer, 0, vertices);
const uniformBuffer = device.createBuffer({ size: 8, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

const pipeline = device.createRenderPipeline({
  layout: 'auto',
  vertex: {
    module: shader,
    entryPoint: 'vertex',
    buffers: [ {
      arrayStride: 20,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x2' },
        { shaderLocation: 1, offset: 8, format: 'float32x3' },
      ],
    } ],
  },
  fragment: { module: shader, entryPoint: 'fragment', targets: [ { format } ] },
  primitive: { topology: 'triangle-list' },
});
const bindGroup = device.createBindGroup({
  layout: pipeline.getBindGroupLayout(0),
  entries: [ { binding: 0, resource: { buffer: uniformBuffer } } ],
});

const uniforms = new Float32Array(2);
const frame = time => {
  uniforms[0] = time / 1000;
  uniforms[1] = canvas.width / canvas.height;
  device.queue.writeBuffer(uniformBuffer, 0, uniforms);

  const encoder = device.createCommandEncoder();
  const pass = encoder.beginRenderPass({
    colorAttachments: [ { view: context.getCurrentTexture().createView(), clearValue: [ 0.05, 0.05, 0.08, 1 ], loadOp: 'clear', storeOp: 'store' } ],
  });
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindGroup);
  pass.setVertexBuffer(0, vertexBuffer);
  pass.draw(3);
  pass.end();
  device.queue.submit([ encoder.finish() ]);
  requestAnimationFrame(frame);
};
requestAnimationFrame(frame);

addEventListener('resize', () => {
  canvas.width = innerWidth * devicePixelRatio;
  canvas.height = innerHeight * devicePixelRatio;
});
