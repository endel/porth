// a call's values as the view GL reads them from: other arrays converted, and the part an offset and a length name. One
// that reaches past the end is empty, which a uniform call answers with an error
const part = (view, offset, length) => {
  const start = offset >>> 0, end = length ? start + (length >>> 0) : view.length;
  return start > end || end > view.length ? view.subarray(0, 0) : view.subarray(start, end);
};
export const f32 = (data, offset, length) => {
  const view = data instanceof Float32Array ? data : new Float32Array(data);
  return offset || length ? part(view, offset, length) : view;
};
export const i32 = (data, offset, length) => {
  const view = data instanceof Int32Array ? data : new Int32Array(data);
  return offset || length ? part(view, offset, length) : view;
};
export const u32 = (data, offset, length) => {
  const view = data instanceof Uint32Array ? data : new Uint32Array(data);
  return offset || length ? part(view, offset, length) : view;
};
