import macro from 'vtk.js/Sources/macros';
import { extendPageStorage } from 'vtk.js/Sources/Rendering/WebGPU/Helpers/PageStorage';

// Floats per Gaussian tuple: position and opacity, scale, rotation
// quaternion (w, x, y, z), and RGBA colour.
export const TUPLE_FLOATS = 16;
export const TUPLE_BYTES = TUPLE_FLOATS * Float32Array.BYTES_PER_ELEMENT;

/**
 * Packs tuples in the storage layout from flat per-point arrays. Positions are
 * page-local xyz. Missing scales default to 1, rotations to identity, colors
 * to opaque white and opacities to 1. Colors are linear RGBA in 0..1; their
 * alpha is unused because the opacity replaces it.
 */
export function packGaussianTuples({
  count,
  positions,
  opacities,
  scales,
  rotations,
  colors,
}) {
  const data = new Float32Array(count * TUPLE_FLOATS);
  for (let id = 0; id < count; id++) {
    const offset = id * TUPLE_FLOATS;
    data[offset] = positions[id * 3];
    data[offset + 1] = positions[id * 3 + 1];
    data[offset + 2] = positions[id * 3 + 2];
    data[offset + 3] = opacities ? opacities[id] : 1;
    for (let axis = 0; axis < 3; axis++) {
      data[offset + 4 + axis] = scales ? scales[id * 3 + axis] : 1;
    }
    data[offset + 8] = rotations ? rotations[id * 4] : 1;
    data[offset + 9] = rotations ? rotations[id * 4 + 1] : 0;
    data[offset + 10] = rotations ? rotations[id * 4 + 2] : 0;
    data[offset + 11] = rotations ? rotations[id * 4 + 3] : 0;
    for (let channel = 0; channel < 4; channel++) {
      data[offset + 12 + channel] = colors ? colors[id * 4 + channel] : 1;
    }
  }
  return data;
}

// ----------------------------------------------------------------------------
// Object factory
// ----------------------------------------------------------------------------

export function extend(publicAPI, model, initialValues = {}) {
  extendPageStorage(publicAPI, model, initialValues, {
    label: 'gaussianPages',
    tupleBytes: TUPLE_BYTES,
    arrayTypes: [Float32Array],
    subject: 'Gaussian',
    tupleError: 'Gaussian tuples require whole Float32 tuples.',
  });
  model.classHierarchy.push('vtkWebGPUGaussianPageStorage');
}

// ----------------------------------------------------------------------------

export const newInstance = macro.newInstance(
  extend,
  'vtkWebGPUGaussianPageStorage'
);

// ----------------------------------------------------------------------------

export default { newInstance, extend, packGaussianTuples, TUPLE_BYTES };
