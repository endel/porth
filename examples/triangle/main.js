// plain browser code: WebGL2 + requestAnimationFrame, nothing porffor-specific
document.title = 'WebGL2 triangle';

const canvas = document.createElement('canvas');
canvas.width = 640 * devicePixelRatio;
canvas.height = 480 * devicePixelRatio;
canvas.style.width = '640px';
canvas.style.height = '480px';
document.body.appendChild(canvas);

const gl = canvas.getContext('webgl2');

const vertexSource = `#version 300 es
in vec2 aPosition;
in vec3 aColor;
uniform float uTime;
uniform float uAspect;
out vec3 vColor;
void main() {
  float c = cos(uTime), s = sin(uTime);
  vec2 p = mat2(c, s, -s, c) * aPosition;
  gl_Position = vec4(p.x / uAspect, p.y, 0.0, 1.0);
  vColor = aColor;
}`;

const fragmentSource = `#version 300 es
precision highp float;
in vec3 vColor;
uniform float uTime;
out vec4 outColor;
void main() {
  outColor = vec4(vColor * (0.8 + 0.2 * sin(uTime * 3.0)), 1.0);
}`;

const compile = (type, source) => {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
  return shader;
};

const program = gl.createProgram();
gl.attachShader(program, compile(gl.VERTEX_SHADER, vertexSource));
gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragmentSource));
gl.linkProgram(program);
if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));

// x, y, r, g, b
const vertices = new Float32Array([
   0.0,  0.8,   1.0,  0.25, 0.25,
  -0.7, -0.45,  0.25, 1.0,  0.25,
   0.7, -0.45,  0.25, 0.45, 1.0,
]);

const vao = gl.createVertexArray();
gl.bindVertexArray(vao);
gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);

const aPosition = gl.getAttribLocation(program, 'aPosition');
const aColor = gl.getAttribLocation(program, 'aColor');
gl.enableVertexAttribArray(aPosition);
gl.vertexAttribPointer(aPosition, 2, gl.FLOAT, false, 20, 0);
gl.enableVertexAttribArray(aColor);
gl.vertexAttribPointer(aColor, 3, gl.FLOAT, false, 20, 8);

const uTime = gl.getUniformLocation(program, 'uTime');
const uAspect = gl.getUniformLocation(program, 'uAspect');

// a timer alongside the frame loop: both share the event loop
let frames = 0;
setInterval(() => {
  console.log(`${frames} fps`);
  frames = 0;
}, 1000);

const frame = now => {
  gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
  gl.clearColor(0.08, 0.08, 0.12, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);

  gl.useProgram(program);
  gl.uniform1f(uTime, now / 1000);
  gl.uniform1f(uAspect, gl.drawingBufferWidth / gl.drawingBufferHeight);
  gl.bindVertexArray(vao);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  frames++;
  requestAnimationFrame(frame);
};
requestAnimationFrame(frame);
