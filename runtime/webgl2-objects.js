// the WebGL object wrappers: each holds the GL name (or location) it stands for
export class WebGLObject {
  constructor(handle) {
    this._h = handle;
  }
}

export class WebGLBuffer extends WebGLObject {}
export class WebGLTexture extends WebGLObject {}
export class WebGLFramebuffer extends WebGLObject {}
export class WebGLRenderbuffer extends WebGLObject {}
export class WebGLVertexArrayObject extends WebGLObject {}
export class WebGLSampler extends WebGLObject {}
export class WebGLQuery extends WebGLObject {}
export class WebGLTransformFeedback extends WebGLObject {}
export class WebGLShader extends WebGLObject {}
export class WebGLProgram extends WebGLObject {}
export class WebGLUniformLocation extends WebGLObject {}
export class WebGLSync extends WebGLObject {}

export class WebGLActiveInfo {
  constructor(name, size, type) {
    this.name = name;
    this.size = size;
    this.type = type;
  }
}

export class WebGLShaderPrecisionFormat {
  constructor(rangeMin, rangeMax, precision) {
    this.rangeMin = rangeMin;
    this.rangeMax = rangeMax;
    this.precision = precision;
  }
}
