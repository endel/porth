// a headset session drawn with plain WebGL: each eye its own colour, a square ahead of the viewer, and what the
// session said along the way. PORTH_XR_FRAMES=n ends it after n frames.
const canvas = document.createElement('canvas');
document.body.appendChild(canvas);
const gl = canvas.getContext('webgl2', { xrCompatible: true });
const limit = Number(process.env.PORTH_XR_FRAMES ?? 0);

const shader = (type, source) => {
  const s = gl.createShader(type);
  gl.shaderSource(s, source);
  gl.compileShader(s);
  return s;
};
const program = gl.createProgram();
gl.attachShader(program, shader(gl.VERTEX_SHADER, `#version 300 es
uniform mat4 projection, view;
in vec3 position;
out vec2 at;
void main() { at = position.xy; gl_Position = projection * view * vec4(position, 1.0); }`));
gl.attachShader(program, shader(gl.FRAGMENT_SHADER, `#version 300 es
precision mediump float;
in vec2 at;
out vec4 color;
void main() { color = vec4(0.1, at.y > 0.0 ? 0.9 : 0.5, 0.1, 1.0); }`));
gl.linkProgram(program);
const projection = gl.getUniformLocation(program, 'projection'), view = gl.getUniformLocation(program, 'view');
// a half-metre square, a metre and a half ahead: its top half is the brighter
gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([ -0.25, -0.25, -1.5, 0.25, -0.25, -1.5, -0.25, 0.25, -1.5, 0.25, 0.25, -1.5 ]), gl.STATIC_DRAW);
gl.enableVertexAttribArray(0);
gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

const run = async () => {
  console.log('immersive-vr supported:', await navigator.xr.isSessionSupported('immersive-vr'));
  const session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: [ 'local-floor' ] });
  session.addEventListener('end', () => {
    console.log('session ended');
    process.exit(0);
  });
  session.addEventListener('visibilitychange', () => console.log('visibility', session.visibilityState));
  const layer = new XRWebGLLayer(session, gl);
  session.updateRenderState({ baseLayer: layer });
  console.log('layer', layer.framebufferWidth, layer.framebufferHeight, 'antialias', layer.antialias);
  const space = await session.requestReferenceSpace('local');
  // the same room seen from a metre to the right and turned a quarter left: the viewer should be at x -1, then z -1
  const moved = space.getOffsetReferenceSpace(new XRRigidTransform({ x: 1, y: 0, z: 0 }));
  const turned = moved.getOffsetReferenceSpace(new XRRigidTransform({}, { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }));
  const viewerSpace = await session.requestReferenceSpace('viewer'), floor = await session.requestReferenceSpace('local-floor');
  session.requestReferenceSpace('bounded-floor').catch(err => console.log('bounded-floor:', err.name));
  const xyz = t => `${t.position.x.toFixed(3)} ${t.position.y.toFixed(3)} ${t.position.z.toFixed(3)}`;
  let frames = 0;
  const frame = (time, xrFrame) => {
    session.requestAnimationFrame(frame);
    const pose = xrFrame.getViewerPose(space);
    if (pose === null) return;
    if (frames++ === 0) {
      const p = pose.transform.position, v = layer.getViewport(pose.views[1]);
      console.log('moved', xyz(xrFrame.getViewerPose(moved).transform), '| turned', xyz(xrFrame.getViewerPose(turned).transform));
      console.log('getPose viewer in local', xyz(xrFrame.getPose(viewerSpace, space).transform), '| in moved', xyz(xrFrame.getPose(viewerSpace, moved).transform), '| local in floor', xyz(xrFrame.getPose(space, floor).transform));
      const m = pose.views[0].transform.matrix, inv = pose.views[0].transform.inverse.matrix;
      console.log('left eye x', m[12].toFixed(3), 'inverse x', inv[12].toFixed(3), 'projection', [ 0, 5, 10, 11, 14 ].map(i => pose.views[0].projectionMatrix[i].toFixed(3)).join(' '));
      console.log('first pose', p.x.toFixed(3), p.y.toFixed(3), p.z.toFixed(3), 'views', pose.views.length, 'right viewport', v.x, v.y, v.width, v.height);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
    gl.useProgram(program);
    gl.enable(gl.SCISSOR_TEST);
    for (const eye of pose.views) {
      const v = layer.getViewport(eye);
      gl.viewport(v.x, v.y, v.width, v.height);
      gl.scissor(v.x, v.y, v.width, v.height);
      if (eye.eye === 'left') gl.clearColor(0.8, 0.1, 0.1, 1); else gl.clearColor(0.1, 0.1, 0.8, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix4fv(projection, false, eye.projectionMatrix);
      gl.uniformMatrix4fv(view, false, eye.transform.inverse.matrix);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.disable(gl.SCISSOR_TEST);
    if (frames === limit) session.end().then(() => console.log('end() resolved'));
  };
  session.requestAnimationFrame(frame);
};
run().catch(err => console.error('failed:', err.name, err.message));
