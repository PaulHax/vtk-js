import vtkWebGPUBuffer from '../Buffer';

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

/** Throws unless value is a positive safe integer. */
export function requireCount(value: number, name: string): number;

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
  requireCount: typeof requireCount;
};
export default vtkWebGPUPageStorage;
