import macro from 'vtk.js/Sources/macros';
import { extendPageStorage } from 'vtk.js/Sources/Rendering/WebGPU/Helpers/PageStorage';

// Floats per Gaussian tuple: position and opacity, scale, rotation
// quaternion (w, x, y, z), and RGBA colour.
export const TUPLE_FLOATS = 16;
export const TUPLE_BYTES = TUPLE_FLOATS * Float32Array.BYTES_PER_ELEMENT;

// Signed RGB triples need padding between points for word-aligned GPU reads.

export const HARMONICS_COEFFICIENTS = [0, 9, 24, 45];
export const HARMONICS_TUPLE_BYTES = [0, 12, 24, 48];

const UNIT_FRAME = [1, 0, 0, 0, 1, 0, 0, 0, 1];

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

export function packGaussianHarmonics({
  count,
  degree: shOrder,
  coefficients: shCoefficients,
}) {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error('The point count must be a nonnegative integer.');
  }
  if (![1, 2, 3].includes(shOrder)) {
    throw new Error('Use degree 1, 2 or 3 for packed coefficients.');
  }
  const coefficientCount = HARMONICS_COEFFICIENTS[shOrder];
  if (shCoefficients.length < count * coefficientCount) {
    throw new Error('Too few RGB coefficients for this point count.');
  }
  const tupleStride = HARMONICS_TUPLE_BYTES[shOrder];
  const packed = new Int8Array(count * tupleStride);
  if (
    tupleStride === coefficientCount &&
    shCoefficients.length === packed.length
  ) {
    packed.set(shCoefficients);
    return packed;
  }
  for (let point = 0; point < count; point++) {
    for (let i = 0; i < coefficientCount; i++) {
      packed[point * tupleStride + i] =
        shCoefficients[point * coefficientCount + i];
    }
  }
  return packed;
}

// ----------------------------------------------------------------------------
// Object factory
// ----------------------------------------------------------------------------

export function extend(publicAPI, model, initialValues = {}) {
  const { harmonicDegree: shDegree = 0 } = initialValues;
  if (![0, 1, 2, 3].includes(shDegree)) {
    throw new Error('harmonicDegree must be 0, 1, 2 or 3.');
  }
  let basisRevision = 0;
  let pageFrames = new Float64Array(0);
  function resetFrame(page) {
    pageFrames.set(UNIT_FRAME, page * 9);
    basisRevision++;
  }

  function resizeFrames(pageCount) {
    const next = new Float64Array(pageCount * 9);
    next.set(pageFrames);
    for (let offset = pageFrames.length; offset < next.length; offset += 9) {
      next.set(UNIT_FRAME, offset);
    }
    pageFrames = next;
    basisRevision++;
  }

  const surface = extendPageStorage(publicAPI, model, initialValues, {
    label: 'gaussianPages',
    resetPage: shDegree ? resetFrame : undefined,
    growPages: shDegree ? resizeFrames : undefined,
    tupleBytes: TUPLE_BYTES,
    arrayTypes: [Float32Array],
    subject: 'Gaussian',
    tupleError: 'Gaussian tuples require whole Float32 tuples.',
    plane: shDegree
      ? {
          label: 'gaussianHarmonics',
          tupleBytes: HARMONICS_TUPLE_BYTES[shDegree],
          arrayTypes: [Int8Array],
          tupleError: `Expected complete ${HARMONICS_TUPLE_BYTES[shDegree]}-byte Int8 tuples for degree ${shDegree}.`,
        }
      : null,
  });
  model.harmonicDegree = shDegree;
  model.classHierarchy.push('vtkWebGPUGaussianPageStorage');
  macro.get(publicAPI, model, ['harmonicDegree']);

  if (shDegree) resizeFrames(model.pageCount);

  function checkFramePage(page) {
    if (!shDegree) {
      throw new Error('This storage has no harmonics buffer.');
    }
    if (!Number.isInteger(page) || page < 0 || page >= model.pageCount) {
      throw new Error(`Unknown harmonics page ${page}.`);
    }
  }

  publicAPI.getHarmonicsTupleBytes = () => HARMONICS_TUPLE_BYTES[shDegree];
  publicAPI.getHarmonicsBuffer = surface.getPlaneBuffer;
  publicAPI.getHarmonicsPageByteLength = surface.getPlanePageByteLength;
  publicAPI.writeHarmonics = surface.writePlaneTuples;

  publicAPI.setPageHarmonicsFrame = (pointPage, frameState) => {
    checkFramePage(pointPage);
    if (
      frameState.length !== 9 ||
      !Array.from(frameState).every(Number.isFinite)
    ) {
      throw new Error('A harmonics frame needs nine finite values.');
    }
    pageFrames.set(frameState, pointPage * 9);
    basisRevision++;
  };

  publicAPI.getPageHarmonicsFrame = (pointPage) => {
    checkFramePage(pointPage);
    return Array.from(pageFrames.subarray(pointPage * 9, pointPage * 9 + 9));
  };

  publicAPI.getHarmonicsFrameRevision = () => basisRevision;
  publicAPI.getPageHarmonicsFramesByReference = () => pageFrames;
}

// ----------------------------------------------------------------------------

export const newInstance = macro.newInstance(
  extend,
  'vtkWebGPUGaussianPageStorage'
);

// ----------------------------------------------------------------------------

export default {
  newInstance,
  extend,
  packGaussianTuples,
  packGaussianHarmonics,
  TUPLE_BYTES,
  HARMONICS_TUPLE_BYTES,
};
