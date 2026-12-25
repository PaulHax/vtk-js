import { vtkObject } from '../../../interfaces';
import { Vector3 } from '../../../types';
import vtkWebGPUBuffer from '../Buffer';
import vtkWebGPUDevice from '../Device';

export type IPageStorageInitialValues = {
  /** Tuples per page. Default 65536. */
  pageTupleCount?: number;
  /** Number of pages until grow(). Default 1. */
  pageCount?: number;
  /** GPU buffer label. */
  label?: string;
};

/** The methods that every page storage has, whatever its tuples hold. */
export type PageStorage = vtkObject & {
  getPageTupleCount(): number;
  getPageCount(): number;
  getLabel(): string;

  /** Bytes of the tuples of one page. */
  getPageByteLength(): number;
  /** Bytes of the tuples of all pages. */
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
   * Create the GPU buffers on this device, unless they already exist there,
   * and return the generation. New buffers start a generation with zeroed
   * pages; allocations and origins carry over. The buffers live on one device
   * at a time: views on different devices need separate storages.
   */
  attachDevice(device: vtkWebGPUDevice): number;
  getDevice(): vtkWebGPUDevice | null;
  /** Zero until a buffer exists, then incremented by every new buffer. */
  getGeneration(): number;
  getBuffer(): vtkWebGPUBuffer | null;
  /** Increments on tuple writes, origin edits and buffer replacement. */
  getContentsRevision(): number;

  /**
   * Add pages at the end, up to pageCount. Existing pages keep their slots,
   * allocations, origins and contents: the GPU copies them into larger
   * buffers, so ranges and orders over them stay valid and the generation is
   * unchanged. Returns false when the storage already has pageCount pages.
   * Throws when asked to shrink or when a buffer would exceed the device
   * limits.
   */
  grow(pageCount: number): boolean;

  /** Destroy the GPU buffers. The next attachDevice starts a new generation. */
  releaseGraphicsResources(): void;
};

export type PageStorageLayout = {
  /** Default GPU buffer label. */
  label: string;
  /** Bytes per tuple, rounded to a word. */
  tupleBytes: number;
  /** Typed array types that writeTuples accepts. */
  arrayTypes: (Float32ArrayConstructor | Uint32ArrayConstructor)[];
  /** Subject of error messages, for example 'Gaussian'. */
  subject: string;
  /** Message thrown for tuples of the wrong type or length. */
  tupleError: string;
  /** Extra attributes stored at matching slots for the life of the page. */
  plane?: PageStoragePlaneLayout | null;
  /** Initialize metadata before any change notification. */
  resetPage?: (page: number) => void;
  growPages?: (pageCount: number) => void;
};

export type PageStoragePlaneLayout = {
  label: string;
  /** Bytes between tuples, divisible by four. */
  tupleBytes: number;
  arrayTypes: Int8ArrayConstructor[];
  tupleError: string;
};

export type PageStoragePlane = {
  getPlaneBuffer(): vtkWebGPUBuffer | null;
  getPlanePageByteLength(): number;
  /** Write whole tuples to a live page. Returns bytes written. */
  writePlaneTuples(
    pointPage: number,
    tupleStart: number,
    pointTuples: ArrayBufferView
  ): number;
};

/**
 * Add the page storage methods (allocatePage, releasePage, setPageOrigin,
 * writeTuples, grow, attachDevice and their getters) to a vtk object.
 */
export function extendPageStorage(
  publicAPI: object,
  model: object,
  initialValues: object,
  layout: PageStorageLayout
): PageStoragePlane;

declare const vtkWebGPUPageStorage: {
  extendPageStorage: typeof extendPageStorage;
};
export default vtkWebGPUPageStorage;
