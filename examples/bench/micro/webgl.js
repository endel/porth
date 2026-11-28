// WebGL2 calls as a renderer makes them. Each run ends in gl.finish(), so work a browser hands to another
// process is counted too
import { bench, report } from './harness.js';

const canvas = document.createElement('canvas');
canvas.width = 256;
canvas.height = 256;
document.body.appendChild(canvas);
const gl = canvas.getContext('webgl2');

const compile = (type, source) => { const shader = gl.createShader(type); gl.shaderSource(shader, source); gl.compileShader(shader); return shader; };
const program = gl.createProgram();
gl.attachShader(program, compile(gl.VERTEX_SHADER, `#version 300 es
in vec2 aPosition; uniform mat4 uMatrix; uniform vec3 uOffset; uniform float uScale;
void main() { gl_Position = uMatrix * vec4(aPosition * uScale + uOffset.xy, 0.0, 1.0); }`));
gl.attachShader(program, compile(gl.FRAGMENT_SHADER, `#version 300 es
precision highp float; uniform vec4 uColor; uniform sampler2D uMap; out vec4 color;
void main() { color = uColor + texture(uMap, vec2(0.5)) * 0.001; }`));
gl.linkProgram(program);
gl.useProgram(program);
const uMatrix = gl.getUniformLocation(program, 'uMatrix'), uOffset = gl.getUniformLocation(program, 'uOffset'), uScale = gl.getUniformLocation(program, 'uScale'), uColor = gl.getUniformLocation(program, 'uColor');
const matrix = new Float32Array([ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ]);
const vao = gl.createVertexArray(), vao2 = gl.createVertexArray();
gl.bindVertexArray(vao);
const buffer = gl.createBuffer(), small = new Float32Array([ 0, 0.01, -0.01, -0.01, 0.01, -0.01 ]);
gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
gl.bufferData(gl.ARRAY_BUFFER, small, gl.DYNAMIC_DRAW);
gl.enableVertexAttribArray(0);
gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
const indices = gl.createBuffer();
gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([ 0, 1, 2 ]), gl.STATIC_DRAW);
const texture = gl.createTexture(), texture2 = gl.createTexture(), pixels = new Uint8Array(64 * 64 * 4), big = new Float32Array(16384);
for (const t of [ texture, texture2 ]) {
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 64, 64, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
}
const bigBuffer = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, bigBuffer);
gl.bufferData(gl.ARRAY_BUFFER, big, gl.DYNAMIC_DRAW);
gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
gl.uniformMatrix4fv(uMatrix, false, matrix);
gl.uniform1f(uScale, 1);

bench('uniform1f', n => { for (let i = 0; i < n; i++) gl.uniform1f(uScale, 1 + (i & 3)); gl.finish(); return n; });
bench('uniform3f', n => { for (let i = 0; i < n; i++) gl.uniform3f(uOffset, (i & 63) / 64 - 0.5, 0, 0); gl.finish(); return n; });
bench('uniform4fv', n => { const c = new Float32Array([ 1, 0.5, 0.2, 1 ]); for (let i = 0; i < n; i++) gl.uniform4fv(uColor, c); gl.finish(); return n; });
bench('uniformMatrix4fv', n => { for (let i = 0; i < n; i++) gl.uniformMatrix4fv(uMatrix, false, matrix); gl.finish(); return n; });
bench('bindBuffer', n => { for (let i = 0; i < n; i++) gl.bindBuffer(gl.ARRAY_BUFFER, (i & 1) === 0 ? buffer : bigBuffer); gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.finish(); return n; });
bench('bindVertexArray', n => { for (let i = 0; i < n; i++) gl.bindVertexArray((i & 1) === 0 ? vao2 : vao); gl.bindVertexArray(vao); gl.finish(); return n; });
bench('bindTexture and activeTexture', n => { for (let i = 0; i < n; i++) { gl.activeTexture(gl.TEXTURE0 + (i & 1)); gl.bindTexture(gl.TEXTURE_2D, (i & 2) === 0 ? texture : texture2); } gl.activeTexture(gl.TEXTURE0); gl.finish(); return n; });
bench('enable, disable, depthFunc, blendFunc', n => { for (let i = 0; i < n; i++) { if ((i & 1) === 0) gl.enable(gl.BLEND); else gl.disable(gl.BLEND); gl.depthFunc((i & 2) === 0 ? gl.LEQUAL : gl.LESS); gl.blendFunc(gl.SRC_ALPHA, (i & 4) === 0 ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA); } gl.disable(gl.BLEND); gl.finish(); return n; });
bench('useProgram', n => { for (let i = 0; i < n; i++) gl.useProgram(program); gl.finish(); return n; });
bench('drawArrays, one small triangle', n => { for (let i = 0; i < n; i++) gl.drawArrays(gl.TRIANGLES, 0, 3); gl.finish(); return n; });
bench('uniform3f and drawElements', n => { for (let i = 0; i < n; i++) { gl.uniform3f(uOffset, (i & 63) / 64 - 0.5, 0, 0); gl.drawElements(gl.TRIANGLES, 3, gl.UNSIGNED_SHORT, 0); } gl.finish(); return n; });
bench('bufferSubData, 24 bytes', n => { for (let i = 0; i < n; i++) gl.bufferSubData(gl.ARRAY_BUFFER, 0, small); gl.finish(); return n; });
bench('bufferSubData, 64 KB', n => { gl.bindBuffer(gl.ARRAY_BUFFER, bigBuffer); for (let i = 0; i < n; i++) gl.bufferSubData(gl.ARRAY_BUFFER, 0, big); gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.finish(); return n; });
bench('texSubImage2D, 64x64 rgba', n => { for (let i = 0; i < n; i++) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 64, 64, gl.RGBA, gl.UNSIGNED_BYTE, pixels); gl.finish(); return n; });
bench('getParameter and getError', n => { let s = 0; for (let i = 0; i < n; i++) s += gl.getParameter(gl.MAX_TEXTURE_SIZE) + gl.getError(); return s; });
bench('clear', n => { for (let i = 0; i < n; i++) gl.clear(gl.COLOR_BUFFER_BIT); gl.finish(); return n; });

report('webgl');
