import macro from 'vtk.js/Sources/macros';
import { extendPageStorage } from 'vtk.js/Sources/Rendering/WebGPU/Helpers/PageStorage';

// Words per point tuple: page-local xyz as float32 and RGBA8 packed into one
// u32, red in the lowest byte.
export const TUPLE_WORDS = 4;
export const TUPLE_BYTES = TUPLE_WORDS * Uint32Array.BYTES_PER_ELEMENT;

/**
 * Packs point tuples from flat per-point arrays. Positions are page-local xyz.
 * Colors are bytes in 0..255 with colorComponents (3 or 4) per point; RGB
 * colours get an alpha of 255, and missing colours are opaque white.
 */
export function packPointTuples({
  count,
  positions,
  colors,
  colorComponents = 4,
}) {
  if (colorComponents !== 3 && colorComponents !== 4) {
    throw new Error('Point colors require 3 or 4 components.');
  }
  const data = new Uint32Array(count * TUPLE_WORDS);
  const xyz = new Float32Array(data.buffer);
  for (let id = 0; id < count; id++) {
    const offset = id * TUPLE_WORDS;
    xyz[offset] = positions[id * 3];
    xyz[offset + 1] = positions[id * 3 + 1];
    xyz[offset + 2] = positions[id * 3 + 2];
    if (colors) {
      const c = id * colorComponents;
      const alpha = colorComponents === 4 ? colors[c + 3] : 255;
      data[offset + 3] =
        (colors[c] |
          (colors[c + 1] << 8) |
          (colors[c + 2] << 16) |
          (alpha << 24)) >>>
        0;
    } else {
      data[offset + 3] = 0xffffffff;
    }
  }
  return data;
}

// ----------------------------------------------------------------------------
// Object factory
// ----------------------------------------------------------------------------

export function extend(publicAPI, model, initialValues = {}) {
  extendPageStorage(publicAPI, model, initialValues, {
    label: 'pointPages',
    tupleBytes: TUPLE_BYTES,
    arrayTypes: [Uint32Array, Float32Array],
    subject: 'Point',
    tupleError: 'Point tuples require whole 16-byte Uint32 or Float32 tuples.',
  });
  model.classHierarchy.push('vtkWebGPUPointPageStorage');
}

// ----------------------------------------------------------------------------

export const newInstance = macro.newInstance(
  extend,
  'vtkWebGPUPointPageStorage'
);

// ----------------------------------------------------------------------------

export default { newInstance, extend, packPointTuples, TUPLE_BYTES };
