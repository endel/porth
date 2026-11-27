// browser globals backed by a native window: import this before page code
import { HTMLCanvasElement } from './dom.js';
import './canvas2d.js';
import './web.js';
import './audio.js';
import './frames.js';
import { WebGL2RenderingContext } from './webgl2.js';
import {
  WebGLBuffer, WebGLTexture, WebGLFramebuffer, WebGLRenderbuffer, WebGLVertexArrayObject, WebGLSampler, WebGLQuery,
  WebGLTransformFeedback, WebGLShader, WebGLProgram, WebGLUniformLocation, WebGLSync, WebGLActiveInfo, WebGLShaderPrecisionFormat,
} from './webgl2-objects.js';

// direct writes, see dom.js
globalThis.WebGL2RenderingContext = WebGL2RenderingContext;
// its own class: libraries tell webgl 1 from 2 by `instanceof WebGLRenderingContext`, and every context here is 2
globalThis.WebGLRenderingContext = class WebGLRenderingContext {};
globalThis.WebGLBuffer = WebGLBuffer;
globalThis.WebGLTexture = WebGLTexture;
globalThis.WebGLFramebuffer = WebGLFramebuffer;
globalThis.WebGLRenderbuffer = WebGLRenderbuffer;
globalThis.WebGLVertexArrayObject = WebGLVertexArrayObject;
globalThis.WebGLSampler = WebGLSampler;
globalThis.WebGLQuery = WebGLQuery;
globalThis.WebGLTransformFeedback = WebGLTransformFeedback;
globalThis.WebGLShader = WebGLShader;
globalThis.WebGLProgram = WebGLProgram;
globalThis.WebGLUniformLocation = WebGLUniformLocation;
globalThis.WebGLSync = WebGLSync;
globalThis.WebGLActiveInfo = WebGLActiveInfo;
globalThis.WebGLShaderPrecisionFormat = WebGLShaderPrecisionFormat;

export { HTMLCanvasElement, WebGL2RenderingContext };
