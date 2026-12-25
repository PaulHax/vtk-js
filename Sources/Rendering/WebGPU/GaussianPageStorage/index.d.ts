import { Matrix3x3 } from '../../../types';
import vtkWebGPUBuffer from '../Buffer';
import { IPageStorageInitialValues, PageStorage } from '../Helpers/PageStorage';

/** Floats per tuple. */
export const TUPLE_FLOATS: 16;
/** Bytes per tuple. */
export const TUPLE_BYTES: 64;
/** Signed bytes per point before padding, by degree. */
export const HARMONICS_COEFFICIENTS: readonly [0, 9, 24, 45];
/** Bytes per point after alignment, by degree. */
export const HARMONICS_TUPLE_BYTES: readonly [0, 12, 24, 48];

export type HarmonicDegree = 0 | 1 | 2 | 3;

export type GaussianTupleArrays = {
  count: number;
  /** Page-local xyz per point. */
  positions: ArrayLike<number>;
  /** Defaults to 1. */
  opacities?: ArrayLike<number>;
  /** Standard deviations along the rotated axes; default 1. */
  scales?: ArrayLike<number>;
  /** Quaternions as w, x, y, z; default identity. */
  rotations?: ArrayLike<number>;
  /** Linear RGBA in 0..1; alpha is unused. Default opaque white. */
  colors?: ArrayLike<number>;
};

/**
 * Packs tuples in the storage layout: position and opacity, scale and one
 * unused float, rotation, colour.
 */
export function packGaussianTuples(arrays: GaussianTupleArrays): Float32Array;

export type GaussianHarmonicsArrays = {
  count: number;
  degree: 1 | 2 | 3;
  /**
   * Unpadded RGB triples in basis order, starting with term 1.
   * Scale each channel by 128 and store it as a signed byte.
   */
  coefficients: ArrayLike<number>;
};

/** Pad each point to a four-byte boundary. */
export function packGaussianHarmonics(
  arrays: GaussianHarmonicsArrays
): Int8Array;

/** The label defaults to 'gaussianPages'. */
export type IGaussianPageStorageInitialValues = IPageStorageInitialValues & {
  /**
   * Allocate coefficients for this degree. Leave at zero for tuple
   * colors.
   */
  harmonicDegree?: HarmonicDegree;
};

/**
 * A mapper without gpuSort attaches the storage to its device before drawing.
 * With gpuSort the caller does it.
 */
export type vtkWebGPUGaussianPageStorage = PageStorage & {
  getHarmonicDegree(): HarmonicDegree;

  /**
   * Queue a write of whole tuples into an allocated page, starting at
   * firstTuple, at byte offset (page * pageTupleCount + firstTuple) * 64.
   * The data is copied before this returns. Returns the bytes written.
   */
  writeTuples(page: number, firstTuple: number, tuples: Float32Array): number;

  /** Bytes per padded point. Degree zero returns 0. */
  getHarmonicsTupleBytes(): number;
  /** Total padded coefficient bytes per page. */
  getHarmonicsPageByteLength(): number;
  /** Null until the device has a coefficient buffer. */
  getHarmonicsBuffer(): vtkWebGPUBuffer | null;

  /**
   * Write packed data to an allocated harmonics page. Returns bytes written.
   * Positions stay fixed, preserving the sort order and
   * contents revision.
   */
  writeHarmonics(
    pointPage: number,
    tupleStart: number,
    payload: Int8Array
  ): number;

  /**
   * Map model directions into the page basis with a row-major 3x3 matrix.
   * Use the inverse linear placement for tiles. Pages default to identity.
   * Enable harmonics first.
   */
  setPageHarmonicsFrame(
    pointPage: number,
    frameState: Matrix3x3 | ArrayLike<number>
  ): void;
  getPageHarmonicsFrame(pointPage: number): Matrix3x3;
  /** Revision of the page transforms, independent of sorting. */
  getHarmonicsFrameRevision(): number;
  /** Read-only view of row-major transforms indexed by page. */
  getPageHarmonicsFramesByReference(): Float64Array;
};

export function extend(
  publicAPI: object,
  model: object,
  initialValues?: IGaussianPageStorageInitialValues
): void;

export function newInstance(
  initialValues?: IGaussianPageStorageInitialValues
): vtkWebGPUGaussianPageStorage;

declare const vtkWebGPUGaussianPageStorage: {
  newInstance: typeof newInstance;
  extend: typeof extend;
  packGaussianTuples: typeof packGaussianTuples;
  packGaussianHarmonics: typeof packGaussianHarmonics;
  TUPLE_BYTES: typeof TUPLE_BYTES;
  HARMONICS_TUPLE_BYTES: typeof HARMONICS_TUPLE_BYTES;
};
export default vtkWebGPUGaussianPageStorage;
