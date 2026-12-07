import { vtkObject } from '../../../interfaces';
import { Vector3 } from '../../../types';
import vtkWebGPUBuffer from '../Buffer';
import vtkWebGPUDevice from '../Device';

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

export type IPointPageStorageInitialValues = {
  /** Tuples per page. Default 65536. */
  pageTupleCount?: number;
  /** Number of pages until grow(). Default 1. */
  pageCount?: number;
  /** GPU buffer label. Default 'pointPages'. */
  label?: string;
};

export type vtkWebGPUPointPageStorage = vtkObject & {
  getPageTupleCount(): number;
  getPageCount(): number;
  getLabel(): string;

  /** Bytes per page: pageTupleCount * 16. */
  getPageByteLength(): number;
  /** Bytes of the whole GPU buffer. */
  getByteLength(): number;
  /** pageTupleCount * pageCount. A slot is page * pageTupleCount + tuple. */
  getSlotCount(): number;

  /**
   * Reserve the lowest free page, with a zero origin, or return null when
   * every page is in use. Contents are whatever was last written there.
   */
  allocatePage(): number | null;
  /**
   * Return a page to the free list. Ranges that still reference it are
   * rejected at the next render, so republish them first.
   */
  releasePage(page: number): boolean;
  isPageAllocated(page: number): boolean;
  getAllocatedPageCount(): number;

  /**
   * Model-space origin of the page's tuples, kept in double precision. The
   * mapper turns it into a translation from the stabilized center each frame,
   * so camera moves and origin changes never rewrite tuples.
   */
  setPageOrigin(page: number, origin: Vector3): void;
  getPageOrigin(page: number): Vector3;
  /** Page origins as flat xyz triples, by reference. Treat as read-only. */
  getPageOriginsByReference(): Float64Array;
  /** One byte per page, 1 when the page is allocated, by reference. */
  getAllocationByReference(): Uint8Array;

  /**
   * Create the GPU buffer on this device, unless it already exists there.
   * Each new buffer starts a generation with zeroed pages; allocations and
   * origins carry over. A mapper attaches its own device before drawing, so
   * callers compare getGeneration() with the generation they wrote at. The
   * buffer lives on one device at a time: views on different devices need
   * separate storages.
   */
  attachDevice(device: vtkWebGPUDevice): number;
  getDevice(): vtkWebGPUDevice | null;
  /** Zero until a buffer exists, then incremented by every new buffer. */
  getGeneration(): number;
  getBuffer(): vtkWebGPUBuffer | null;
  /** Increments on tuple writes, origin edits and buffer replacement. */
  getContentsRevision(): number;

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

  /**
   * Add pages at the end, up to pageCount. Existing pages keep their slots,
   * allocations, origins and contents: the GPU copies them into a larger
   * buffer, so ranges over them stay valid and the generation is unchanged.
   * Returns false when the storage already has pageCount pages. Throws when
   * asked to shrink or when the buffer would exceed the device limits.
   */
  grow(pageCount: number): boolean;

  /** Destroy the GPU buffer. The next attachDevice starts a new generation. */
  releaseGraphicsResources(): void;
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
