// WebXR on OpenXR: navigator.xr, an immersive session drawn with WebGL through an XRWebGLLayer.
// Linked only into programs that name navigator.xr (bin/porth.js). platform/porth_xr.zig holds the session,
// platform/porth_xr_gl.c the framebuffers.
import { setVsync } from './native.js';
import { DOMEvent, DOMEventTarget } from './dom.js';
import { frameHooks, wakeLoop } from './frames.js';
import { pollAudio } from './audio.js';
import { WebGLFramebuffer } from './webgl2-objects.js';

Porffor.c`
#include "porth_xr.h"
#include "porth_xr_gl.h"
`;

const debug = process.env.PORTH_DEBUG ? message => console.error(`porth: xr: ${message}`) : () => {};

// platform/porth_xr.h's numbers
const VR = 1, AR = 2;
const ENDED = -1, HIDDEN = 2, VISIBLE = 3, FOCUSED = 4;
const SPACES = { viewer: 0, local: 1, 'local-floor': 2, 'bounded-floor': 3, unbounded: 4 };
const VIEW_FLOATS = 23;

const available = () => {
  let out = 0;
  Porffor.c`${out} = porth_xr_gl_available();`;
  return out === 1;
};
const supports = mode => {
  let out = 0;
  Porffor.c`${out} = porth_xr_supports((int)NUM(${mode}));`;
  return out === 1;
};
const begin = mode => {
  let out = 0;
  Porffor.c`${out} = porth_xr_gl_begin((int)NUM(${mode}));`;
  return out === 1;
};
const poll = () => {
  let out = 0;
  Porffor.c`${out} = porth_xr_poll();`;
  return out;
};
const frameBegin = () => {
  let out = 0;
  Porffor.c`${out} = porth_xr_frame_begin();`;
  return out;
};
const frameEnd = () => {
  Porffor.c`porth_xr_frame_end();`;
};
const submit = () => {
  Porffor.c`porth_xr_gl_submit();`;
};
const requestEnd = () => {
  Porffor.c`porth_xr_end();`;
};
const freeImages = () => {
  Porffor.c`porth_xr_gl_ended();`;
};
const locateViews = (space, near, far, out) => {
  let count = 0;
  Porffor.c`${count} = porth_xr_views((int)NUM(${space}), NUM(${near}), NUM(${far}), (float *)PW_VIEW(${out}));`;
  return count;
};
const locate = (space, base, out) => {
  let found = 0;
  Porffor.c`${found} = porth_xr_locate((int)NUM(${space}), (int)NUM(${base}), (float *)PW_VIEW(${out}));`;
  return found === 1;
};
// the framebuffer's GL name, its size into `size`
const makeLayer = (antialias, size) => {
  const aa = antialias ? 1 : 0;
  let name = 0;
  Porffor.c`{
  unsigned w = 0, h = 0;
  ${name} = porth_xr_gl_layer((int)NUM(${aa}), &w, &h);
  f64 *out = (f64 *)PW_VIEW(${size});
  out[0] = w;
  out[1] = h;
}`;
  return name;
};

const fault = (message, name) => typeof DOMException === 'function' ? new DOMException(message, name) : Object.assign(new Error(message), { name });

// --- poses

const point = (x, y, z, w) => Object.freeze({ x, y, z, w });

class XRRigidTransform {
  constructor(position, orientation) {
    const p = position ?? {}, q = orientation ?? {};
    const x = q.x ?? 0, y = q.y ?? 0, z = q.z ?? 0, w = q.w ?? 1;
    const length = Math.hypot(x, y, z, w) || 1;
    this.position = point(p.x ?? 0, p.y ?? 0, p.z ?? 0, 1);
    this.orientation = point(x / length, y / length, z / length, w / length);
    this._matrix = null;
    this._inverse = null;
  }
  get matrix() {
    if (this._matrix === null) {
      const { x, y, z, w } = this.orientation, p = this.position;
      const m = this._matrix = new Float32Array(16);
      m[0] = 1 - 2 * (y * y + z * z); m[1] = 2 * (x * y + z * w); m[2] = 2 * (x * z - y * w);
      m[4] = 2 * (x * y - z * w); m[5] = 1 - 2 * (x * x + z * z); m[6] = 2 * (y * z + x * w);
      m[8] = 2 * (x * z + y * w); m[9] = 2 * (y * z - x * w); m[10] = 1 - 2 * (x * x + y * y);
      m[12] = p.x; m[13] = p.y; m[14] = p.z; m[15] = 1;
    }
    return this._matrix;
  }
  get inverse() {
    if (this._inverse === null) {
      const q = this.orientation, back = { x: -q.x, y: -q.y, z: -q.z, w: q.w };
      const p = rotate(back, this.position);
      this._inverse = new XRRigidTransform({ x: -p.x, y: -p.y, z: -p.z }, back);
      this._inverse._inverse = this;
    }
    return this._inverse;
  }
}

const rotate = (q, v) => {
  // v + 2 q.xyz x (q.xyz x v + q.w v)
  const cx = q.y * v.z - q.z * v.y + q.w * v.x, cy = q.z * v.x - q.x * v.z + q.w * v.y, cz = q.x * v.y - q.y * v.x + q.w * v.z;
  return { x: v.x + 2 * (q.y * cz - q.z * cy), y: v.y + 2 * (q.z * cx - q.x * cz), z: v.z + 2 * (q.x * cy - q.y * cx) };
};

// a then b: where b's pose, given in a's frame, is in a's parent
const compose = (a, b) => {
  const q = a.orientation, r = b.orientation, p = rotate(q, b.position);
  return new XRRigidTransform({ x: a.position.x + p.x, y: a.position.y + p.y, z: a.position.z + p.z }, {
    x: q.w * r.x + q.x * r.w + q.y * r.z - q.z * r.y,
    y: q.w * r.y - q.x * r.z + q.y * r.w + q.z * r.x,
    z: q.w * r.z + q.x * r.y - q.y * r.x + q.z * r.w,
    w: q.w * r.w - q.x * r.x - q.y * r.y - q.z * r.z,
  });
};

const poseAt = (f, at) => new XRRigidTransform({ x: f[at], y: f[at + 1], z: f[at + 2] }, { x: f[at + 3], y: f[at + 4], z: f[at + 5], w: f[at + 6] });

class XRSpace extends DOMEventTarget {}

class XRReferenceSpace extends XRSpace {
  constructor(session, type, offset) {
    super();
    this._session = session;
    this._type = type;
    // where this space's origin is in the native one
    this._offset = offset;
  }
  getOffsetReferenceSpace(originOffset) {
    return new XRReferenceSpace(this._session, this._type, this._offset === null ? originOffset : compose(this._offset, originOffset));
  }
}

class XRViewport {
  constructor(x, y, width, height) {
    this.x = x;
    this.y = y;
    this.width = width;
    this.height = height;
  }
}

class XRView {
  constructor(index, transform, projectionMatrix) {
    this._index = index;
    this.eye = index === 0 ? 'left' : 'right';
    this.transform = transform;
    this.projectionMatrix = projectionMatrix;
    this.recommendedViewportScale = null;
  }
  requestViewportScale() {}
}

class XRPose {
  constructor(transform) {
    this.transform = transform;
    this.emulatedPosition = false;
    this.linearVelocity = null;
    this.angularVelocity = null;
  }
}

class XRViewerPose extends XRPose {
  constructor(transform, views) {
    super(transform);
    this.views = views;
  }
}

const scratch = new Float32Array(2 * VIEW_FLOATS);

class XRFrame {
  constructor(session) {
    this.session = session;
    this.predictedDisplayTime = performance.now();
    this._active = true;
  }
  _check(space) {
    if (!this._active) throw fault('The frame is over: an XRFrame is only good inside its callback.', 'InvalidStateError');
    if (!(space instanceof XRReferenceSpace) || space._session !== this.session) throw fault('The space is not one of this session\'s.', 'InvalidStateError');
  }
  getViewerPose(referenceSpace) {
    this._check(referenceSpace);
    const state = this.session.renderState, native = SPACES[referenceSpace._type];
    const back = referenceSpace._offset === null ? null : referenceSpace._offset.inverse;
    if (!locate(SPACES.viewer, native, scratch)) return null;
    const viewer = poseAt(scratch, 0);
    const count = locateViews(native, state.depthNear, state.depthFar, scratch);
    if (count === 0) return null;
    const views = [];
    for (let i = 0; i < count; i++) {
      const at = i * VIEW_FLOATS, eye = poseAt(scratch, at);
      views.push(new XRView(i, back === null ? eye : compose(back, eye), scratch.slice(at + 7, at + VIEW_FLOATS)));
    }
    return new XRViewerPose(back === null ? viewer : compose(back, viewer), views);
  }
  getPose(space, baseSpace) {
    this._check(space);
    this._check(baseSpace);
    if (!locate(SPACES[space._type], SPACES[baseSpace._type], scratch)) return null;
    // base's offset undone, the space's own applied
    let pose = poseAt(scratch, 0);
    if (space._offset !== null) pose = compose(pose, space._offset);
    if (baseSpace._offset !== null) pose = compose(baseSpace._offset.inverse, pose);
    return new XRPose(pose);
  }
}

// --- the layer

class XRWebGLLayer {
  constructor(session, context, init = {}) {
    if (!(session instanceof XRSession) || session._ended) throw fault('The session has ended.', 'InvalidStateError');
    this._session = session;
    this._context = context;
    this.antialias = init.antialias !== false;
    // depth is the page's own business here: none is handed to the headset
    this.ignoreDepthValues = true;
    this.fixedFoveation = null;
    const size = new Float64Array(2), name = makeLayer(this.antialias, size);
    if (name === 0) throw fault('The layer\'s framebuffer could not be made.', 'OperationError');
    this.framebuffer = new WebGLFramebuffer(name);
    this.framebufferWidth = size[0];
    this.framebufferHeight = size[1];
    debug(`layer ${this.framebufferWidth}x${this.framebufferHeight}${this.antialias ? ', antialiased' : ''}`);
  }
  getViewport(view) {
    const half = this.framebufferWidth / 2;
    return new XRViewport(view._index * half, 0, half, this.framebufferHeight);
  }
  static getNativeFramebufferScaleFactor() { return 1; }
}

class XRRenderState {
  constructor(from, changes) {
    this.depthNear = changes?.depthNear ?? from?.depthNear ?? 0.1;
    this.depthFar = changes?.depthFar ?? from?.depthFar ?? 1000;
    this.inlineVerticalFieldOfView = null;
    this.baseLayer = changes?.baseLayer !== undefined ? changes.baseLayer : from?.baseLayer ?? null;
  }
}

// --- the session

let current = null;

class XRSession extends DOMEventTarget {
  constructor(mode, features) {
    super();
    this._mode = mode;
    this._ended = false;
    this._ending = [];
    this._frames = [];
    this._nextHandle = 1;
    this._cancelled = new Set();
    this._pending = null;
    this.renderState = new XRRenderState(null, null);
    this.inputSources = [];
    this.visibilityState = 'hidden';
    this.environmentBlendMode = mode === 'immersive-ar' ? 'alpha-blend' : 'opaque';
    this.interactionMode = 'world-space';
    this.enabledFeatures = features;
    this.isSystemKeyboardSupported = false;
  }
  updateRenderState(state = {}) {
    if (this._ended) throw fault('The session has ended.', 'InvalidStateError');
    if (state.baseLayer && state.baseLayer._session !== this) throw fault('The layer belongs to another session.', 'InvalidStateError');
    // takes effect with the next frame
    this._pending = { ...this._pending, ...state };
  }
  requestReferenceSpace(type) {
    if (this._ended) return Promise.reject(fault('The session has ended.', 'InvalidStateError'));
    // bounded-floor needs the play area's outline, which nothing reads yet
    if (!(type in SPACES) || type === 'bounded-floor') return Promise.reject(fault(`No '${type}' reference space here.`, 'NotSupportedError'));
    return Promise.resolve(new XRReferenceSpace(this, type, null));
  }
  requestAnimationFrame(callback) {
    if (this._ended) return 0;
    const handle = this._nextHandle++;
    this._frames.push([ handle, callback ]);
    return handle;
  }
  cancelAnimationFrame(handle) {
    this._cancelled.add(handle);
  }
  end() {
    if (this._ended) return Promise.reject(fault('The session has ended.', 'InvalidStateError'));
    return new Promise(resolve => {
      this._ending.push(resolve);
      requestEnd();
    });
  }
}

const finish = session => {
  debug('session ended');
  current = null;
  session._ended = true;
  session._frames = [];
  freeImages();
  setVsync(true);
  session.dispatchEvent(new DOMEvent('end', { session }));
  for (const resolve of session._ending) resolve();
};

const visibility = { [HIDDEN]: 'hidden', [VISIBLE]: 'visible-blurred', [FOCUSED]: 'visible' };

// once a tick of the frame loop: true while the headset is pacing frames
frameHooks.xr = () => {
  const status = poll();
  const session = current;
  if (session === null) return false;
  if (status === ENDED) {
    finish(session);
    return false;
  }
  const visible = visibility[status];
  if (visible !== undefined && visible !== session.visibilityState) {
    debug(`session ${visible}`);
    session.visibilityState = visible;
    session.dispatchEvent(new DOMEvent('visibilitychange', { session }));
  }

  // waits for the headset's next frame: this is the loop's clock while a session runs
  const draw = frameBegin();
  if (draw < 0) return false;
  if (session._pending !== null) {
    session.renderState = new XRRenderState(session.renderState, session._pending);
    session._pending = null;
  }
  pollAudio();
  const frame = new XRFrame(session), callbacks = session._frames, now = performance.now();
  session._frames = [];
  for (const [ handle, callback ] of callbacks) {
    if (session._cancelled.delete(handle)) continue;
    try {
      callback(now, frame);
    } catch (err) {
      console.error('Uncaught (in an XR animation frame)', err);
    }
  }
  frame._active = false;
  if (draw === 1 && session.renderState.baseLayer !== null) submit();
  frameEnd();
  return true;
};

// --- navigator.xr

const modes = { 'immersive-vr': VR, 'immersive-ar': AR };

class XRSystem extends DOMEventTarget {
  // an inline session is a canvas on the page with no headset: not made here
  isSessionSupported(mode) {
    return Promise.resolve(mode in modes && available() && supports(modes[mode]));
  }
  requestSession(mode, init = {}) {
    if (!(mode in modes) || !available() || !supports(modes[mode])) return Promise.reject(fault(`No '${mode}' session here.`, 'NotSupportedError'));
    if (current !== null) return Promise.reject(fault('A session is already running.', 'InvalidStateError'));
    if (!begin(modes[mode])) return Promise.reject(fault('The session could not start: it draws with the page\'s WebGL context, which has to exist first.', 'OperationError'));
    const asked = [ ...(init.requiredFeatures ?? []), ...(init.optionalFeatures ?? []) ];
    current = new XRSession(mode, [ 'viewer', 'local', ...asked.filter(x => x === 'local-floor' || x === 'unbounded') ]);
    debug(`${mode} session started`);
    // the headset paces frames from here on, not the display
    setVsync(false);
    wakeLoop();
    return Promise.resolve(current);
  }
}

globalThis.__porth_navigator.xr = new XRSystem();
globalThis.XRSystem = XRSystem;
globalThis.XRSession = XRSession;
globalThis.XRFrame = XRFrame;
globalThis.XRSpace = XRSpace;
globalThis.XRReferenceSpace = XRReferenceSpace;
globalThis.XRRigidTransform = XRRigidTransform;
globalThis.XRView = XRView;
globalThis.XRViewport = XRViewport;
globalThis.XRPose = XRPose;
globalThis.XRViewerPose = XRViewerPose;
globalThis.XRRenderState = XRRenderState;
globalThis.XRWebGLLayer = XRWebGLLayer;
