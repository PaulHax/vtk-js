import { vtkObject } from '../../../interfaces';
import { Vector3 } from '../../../types';
import vtkWebGPUBuffer from '../Buffer';
import vtkWebGPUDevice from '../Device';

/** Floats per tuple. */
export const TUPLE_FLOATS: 16;
/** Bytes per tuple. */
export const TUPLE_BYTES: 64;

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

export type IGaussianPageStorageInitialValues = {
  /** Tuples per page. Default 65536. */
  pageTupleCount?: number;
  /** Fixed number of pages. Default 1. */
  pageCount?: number;
  /** GPU buffer label. Default 'gaussianPages'. */
  label?: string;
};

export type vtkWebGPUGaussianPageStorage = vtkObject & {
  getPageTupleCount(): number;
  getPageCount(): number;
  getLabel(): string;

  /** Bytes per page: pageTupleCount * 64. */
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
   * Return a page to the free list. Ranges and orders that still reference
   * it are rejected at the next render, so republish them first.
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
   * Queue a write of whole tuples into an allocated page, starting at
   * firstTuple, at byte offset (page * pageTupleCount + firstTuple) * 64.
   * The data is copied before this returns. Returns the bytes written.
   */
  writeTuples(page: number, firstTuple: number, tuples: Float32Array): number;

  /**
   * Add pages at the end, up to pageCount. Existing pages keep their slots,
   * allocations, origins and contents: the GPU copies them into a larger
   * buffer, so ranges and orders over them stay valid and the generation is
   * unchanged. Returns false when the storage already has pageCount pages.
   * Throws when asked to shrink or when the buffer would exceed the device
   * limits.
   */
  grow(pageCount: number): boolean;

  /** Destroy the GPU buffer. The next attachDevice starts a new generation. */
  releaseGraphicsResources(): void;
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
  TUPLE_BYTES: typeof TUPLE_BYTES;
};
export default vtkWebGPUGaussianPageStorage;
