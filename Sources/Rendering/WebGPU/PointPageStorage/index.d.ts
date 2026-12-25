import { IPageStorageInitialValues, PageStorage } from '../Helpers/PageStorage';

/** 32-bit words per tuple. */
export const TUPLE_WORDS: 4;
/** Bytes per tuple. */
export const TUPLE_BYTES: 16;

export type PointTupleArrays = {
  count: number;
  /** Page-local xyz per point. */
  positions: ArrayLike<number>;
  /** Bytes in 0..255, colorComponents per point. Default opaque white. */
  colors?: ArrayLike<number>;
  /** 3 for RGB (alpha 255) or 4 for RGBA. Default 4. */
  colorComponents?: 3 | 4;
};

/**
 * Packs tuples in the storage layout: page-local position as three float32
 * values, then RGBA8 in one 32-bit word with red in the lowest byte.
 */
export function packPointTuples(arrays: PointTupleArrays): Uint32Array;

/** The label defaults to 'pointPages'. */
export type IPointPageStorageInitialValues = IPageStorageInitialValues;

/**
 * A mapper never attaches the storage to its device: it draws nothing while
 * the storage has no buffer there.
 */
export type vtkWebGPUPointPageStorage = PageStorage & {
  /**
   * Queue a write of whole 16-byte tuples into an allocated page, starting
   * at firstTuple, at byte offset (page * pageTupleCount + firstTuple) * 16.
   * The data is copied before this returns. Returns the bytes written.
   */
  writeTuples(
    page: number,
    firstTuple: number,
    tuples: Uint32Array | Float32Array
  ): number;
};

export function extend(
  publicAPI: object,
  model: object,
  initialValues?: IPointPageStorageInitialValues
): void;

export function newInstance(
  initialValues?: IPointPageStorageInitialValues
): vtkWebGPUPointPageStorage;

/**
 * vtkWebGPUPointPageStorage holds 16-byte point tuples in fixed-size pages
 * of one WebGPU storage buffer, for vtkPointSpriteMapper.setPreparedPointPages.
 */
declare const vtkWebGPUPointPageStorage: {
  newInstance: typeof newInstance;
  extend: typeof extend;
  packPointTuples: typeof packPointTuples;
  TUPLE_BYTES: typeof TUPLE_BYTES;
};
export default vtkWebGPUPointPageStorage;
