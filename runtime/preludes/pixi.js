// what pixi.js needs set before a page's modules run in a native build.
// bin/porth.js copies this beside the program with PIXI_UNSAFE_EVAL filled in

// nothing can be compiled at run time: pixi's interpreted uniform and shader sync
import 'pixi.js/unsafe-eval';
import { GlShaderSystem, loadTextures, uniformParsers } from 'pixi.js';
import { uniformParserFunctions } from 'PIXI_UNSAFE_EVAL/uniforms/uniformSyncFunctions.mjs';
import { uboParserFunctions } from 'PIXI_UNSAFE_EVAL/ubo/uboSyncFunctions.mjs';

// nor can a worker be started from a string of code: images decode on the main thread
loadTextures.config.preferWorkers = false;

// Libraries add uniform parsers as strings of code (uniformParsers.push({ uniform: `...`, ubo: `...` })), which
// the interpreted sync has no function for. These stand in for the ones in use, picked by what the code does.
const known = [
  {
    // a 4x4 matrix object with `elements` (@pixi/3d)
    match: p => p.uniform.includes('uniformMatrix4fv') && p.uniform.includes('.elements'),
    uniform: (name, cu, cv, v, ud, uv, gl) => { gl.uniformMatrix4fv(ud[name].location, false, uv[name].elements); },
    ubo: (name, data, offset, uv) => {
      const v = uv[name].elements;
      for (let i = 0; i < 16; i++) data[offset + i] = v[i];
    },
  },
  {
    // a 3x3 matrix object with `elements`, padded to std140 columns in a block
    match: p => p.uniform.includes('uniformMatrix3fv') && p.uniform.includes('.elements'),
    uniform: (name, cu, cv, v, ud, uv, gl) => { gl.uniformMatrix3fv(ud[name].location, false, uv[name].elements); },
    ubo: (name, data, offset, uv) => {
      const v = uv[name].elements;
      data[offset] = v[0]; data[offset + 1] = v[1]; data[offset + 2] = v[2];
      data[offset + 4] = v[3]; data[offset + 5] = v[4]; data[offset + 6] = v[5];
      data[offset + 8] = v[6]; data[offset + 9] = v[7]; data[offset + 10] = v[8];
    },
  },
  {
    // an { x, y, z } vector
    match: p => p.uniform.includes('uniform3f') && p.uniform.includes('v.x'),
    uniform: (name, cu, cv0, v0, ud, uv, gl) => {
      const cv = ud[name].value, v = uv[name];
      if (cv[0] !== v.x || cv[1] !== v.y || cv[2] !== v.z) {
        cv[0] = v.x; cv[1] = v.y; cv[2] = v.z;
        gl.uniform3f(ud[name].location, v.x, v.y, v.z);
      }
    },
    ubo: (name, data, offset, uv) => {
      const v = uv[name];
      data[offset] = v.x; data[offset + 1] = v.y; data[offset + 2] = v.z;
    },
  },
  {
    // an { r, g, b } color
    match: p => p.uniform.includes('uniform3f') && p.uniform.includes('v.r'),
    uniform: (name, cu, cv0, v0, ud, uv, gl) => {
      const cv = ud[name].value, v = uv[name];
      if (cv[0] !== v.r || cv[1] !== v.g || cv[2] !== v.b) {
        cv[0] = v.r; cv[1] = v.g; cv[2] = v.b;
        gl.uniform3f(ud[name].location, v.r, v.g, v.b);
      }
    },
    ubo: (name, data, offset, uv) => {
      const v = uv[name];
      data[offset] = v.r; data[offset + 1] = v.g; data[offset + 2] = v.b;
    },
  },
];

// parsers are added after this runs, so each spare slot looks its parser up when first used
const resolved = [];
const resolve = at => {
  if (resolved[at]) return resolved[at];
  const parser = uniformParsers[at], found = known.find(x => x.match(parser));
  if (!found) throw new Error(`porth: the uniform parser for ${parser?.type} is only code to generate (${String(parser?.uniform).trim().slice(0, 60)}...)`);
  return resolved[at] = found;
};
for (let at = uniformParserFunctions.length; at < 64; at++) {
  uniformParserFunctions[at] = (name, cu, cv, v, ud, uv, gl) => resolve(at).uniform(name, cu, cv, v, ud, uv, gl);
}
for (let at = uboParserFunctions.length; at < 64; at++) {
  uboParserFunctions[at] = (name, data, offset, uv, v) => resolve(at).ubo(name, data, offset, uv, v);
}

// Binding a shader syncs its resources. Pixi's interpreted sync asks what each resource is on every draw, with
// instanceof chains; this decides once per program, as the code pixi generates in a browser does.
const UNIFORMS = 0, BLOCK = 1, TEXTURE = 2;
GlShaderSystem.prototype._generateShaderSync = function (shader, shaderSystem) {
  const kinds = [], groups = [], keys = [], args = [];
  const programData = shaderSystem._getProgramData(shader.glProgram);
  let textureCount = 0;
  for (const i in shader.groups) {
    const group = shader.groups[i];
    let names = shader._uniformBindMap[i];
    if (group.layout) {
      names = {};
      for (const name in group.layout) names[group.layout[name]] = name;
    }
    for (const j in group.resources) {
      const resource = group.resources[j], type = resource?._resourceType;
      if (type === 'uniformGroup' && !resource.ubo) {
        kinds.push(UNIFORMS); groups.push(i); keys.push(j); args.push(null);
      } else if (type === 'uniformGroup' || type === 'bufferResource') {
        const name = names[Number(j)];
        if (shader.glProgram._uniformBlockData[name]) {
          kinds.push(BLOCK); groups.push(i); keys.push(j); args.push(name);
        }
      } else if (type === 'textureSource' || type === 'textureView') {
        const uniformData = programData.uniformData[names[Number(j)]];
        if (uniformData) {
          // the sampler's unit never changes for this program: set it now
          shaderSystem._gl.uniform1i(uniformData.location, textureCount);
          kinds.push(TEXTURE); groups.push(i); keys.push(j); args.push(textureCount++);
        }
      }
    }
  }
  const count = kinds.length;
  return (renderer, bound, syncData) => {
    const all = bound.groups, program = bound.glProgram;
    for (let k = 0; k < count; k++) {
      const resource = all[groups[k]].resources[keys[k]], kind = kinds[k];
      if (kind === UNIFORMS) renderer.uniformGroup.updateUniformGroup(resource, program, syncData);
        else if (kind === BLOCK) renderer.shader.bindUniformBlock(resource, args[k]);
        else renderer.texture.bind(resource, args[k]);
    }
  };
};
