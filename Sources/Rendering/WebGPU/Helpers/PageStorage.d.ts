export type PageStorageLayout = {
  /** Default GPU buffer label. */
  label: string;
  /** Bytes per tuple, a multiple of four. */
  tupleBytes: number;
  /** Typed array types that writeTuples accepts. */
  arrayTypes: (Float32ArrayConstructor | Uint32ArrayConstructor)[];
  /** Subject of error messages, for example 'Gaussian'. */
  subject: string;
  /** Message thrown for tuples of the wrong type or length. */
  tupleError: string;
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
): void;

declare const vtkWebGPUPageStorage: {
  extendPageStorage: typeof extendPageStorage;
  requireCount: typeof requireCount;
};
export default vtkWebGPUPageStorage;
