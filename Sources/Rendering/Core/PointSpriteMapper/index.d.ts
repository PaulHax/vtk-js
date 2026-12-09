import vtkPointGaussianMapper, {
  IPointGaussianMapperInitialValues,
  PreparedPointPages,
} from '../PointGaussianMapper';
import type { vtkWebGPUPointPageStorage } from '../../WebGPU/PointPageStorage';
import { Bounds } from '../../../types';

/**
 * Points a WebGPU view draws from caller-written point page storage instead
 * of the input data, one instanced draw per range.
 */
export type PreparedPointSpritePages = {
  readonly storage: vtkWebGPUPointPageStorage;
  /**
   * Flat Uint32 [page, firstTuple, count] triples, drawn in sequence. Replace
   * the array to change the ranges; that uploads no tuples.
   */
  readonly ranges: Uint32Array;
  /**
   * Optional Float32 rows of [pointSize, worldSize, fade], one per range.
   * pointSize is in pixels and replaces the actor point size; worldSize is
   * in model units and replaces the mapper worldSize (0 sizes in pixels);
   * fade in [-1, 1] is the fraction of pixels drawn, by 4x4 ordered
   * dithering in the pass the points draw in: 1 or -1 draws the range, 0
   * skips it, f in
   * (0, 1) keeps the pixels whose dither threshold is below f and f in
   * (-1, 0) those whose threshold is at least 1 + f, so ranges at f and
   * f - 1 cover complementary pixels. pointSizeScale applies to both sizes.
   * The rows are looked up by page, so ranges that share a page need the
   * same row. Replace the array to change it: that uploads 16 bytes
   * per storage page and no tuples. Without rows, every range uses the actor
   * point size and the mapper worldSize.
   */
  readonly rangeAttributes?: Float32Array;
  /**
   * 'opaque', the default, ignores the alpha byte of the tuples and draws
   * in the opaque pass with depth writes. 'blend' uses the alpha byte, times
   * the actor opacity, as each point's opacity and draws in the translucent
   * pass, unsorted and without depth writes; a point of alpha 0 draws
   * nothing. One mapper draws all its pages in one mode, so opaque and
   * translucent tiles need a mapper each. As in VTK, the actor's forceOpaque
   * and forceTranslucent, then the mapper's emissive, take precedence over
   * it in choosing the pass.
   */
  readonly alphaMode?: 'opaque' | 'blend';
  /**
   * With alphaMode 'blend' only: Float32 values in [0, 1], one per range,
   * multiplying the alpha of the range's points. Ranges that share a page
   * need the same value; a range at 0 draws nothing.
   */
  readonly rangeOpacities?: Float32Array;
  /** Prop bounds; without them the prop has no bounds. */
  readonly bounds?: Bounds;
};

export type IPointSpriteMapperInitialValues =
  IPointGaussianMapperInitialValues & {
    pointSizeScale?: number;
    circle?: boolean;
    worldSize?: number;
    maximumPointCount?: number;
  };

export type vtkPointSpriteMapper = vtkPointGaussianMapper & {
  /**
   * Get the multiplier applied to the point size.
   */
  getPointSizeScale(): number;

  /**
   * Set a multiplier applied to the actor point size and, when it is
   * enabled, to worldSize, for example a device pixel ratio. Simple points
   * only. Default is 1.
   * @param {Number} pointSizeScale
   */
  setPointSizeScale(pointSizeScale: number): boolean;

  /**
   * Get whether points are drawn round.
   */
  getCircle(): boolean;

  /**
   * Set whether points are drawn as discs instead of squares. The corners
   * are discarded, so they neither draw nor select. Simple points only.
   * Default is false.
   * @param {Boolean} circle
   */
  setCircle(circle: boolean): boolean;

  /**
   * Get the point diameter in model units (0 when sizing in pixels).
   */
  getWorldSize(): number;

  /**
   * Set the point diameter in model units. Each point's pixel size then
   * follows its distance to the camera (perspective) or the parallel scale,
   * through the actor's scale, assumed isotropic. The actor point size,
   * times pointSizeScale, is the smallest size in pixels and the WebGL point
   * size range the largest.
   * Zero sizes points in pixels from the actor point size. Simple points
   * only. Default is 0.
   * @param {Number} worldSize
   */
  setWorldSize(worldSize: number): boolean;

  /**
   * Get the largest number of points drawn, or -1 for all of them.
   */
  getMaximumPointCount(): number;

  /**
   * Draw only the first maximumPointCount points (or splats). Changing the
   * count uploads nothing, so restoring the full cloud is immediate.
   * Finite values are truncated, negative values draw every point, and
   * non-finite values are ignored. Default is -1.
   * @param {Number} maximumPointCount
   */
  setMaximumPointCount(maximumPointCount: number): boolean;

  /**
   * Draw points from caller-owned WebGPU page storage. With point page
   * storage (scaleFactor 0, ranges only), the points are opaque and draw in
   * the opaque pass unless alphaMode is 'blend', and can carry per-range
   * sizes and fades; see PreparedPointSpritePages. Gaussian page storage keeps the behaviour of
   * vtkPointGaussianMapper. maximumPointCount limits the points drawn across
   * all ranges. OpenGL views ignore it. Pass null to return to the input data.
   */
  setPreparedPointPages(
    pages: PreparedPointSpritePages | PreparedPointPages | null
  ): void;
  getPreparedPointPages(): PreparedPointSpritePages | PreparedPointPages | null;
};

/**
 * Method use to decorate a given object (publicAPI+model) with
 * vtkPointSpriteMapper characteristics.
 *
 * @param publicAPI object on which methods will be bounds (public)
 * @param model object on which data structure will be bounds (protected)
 * @param {IPointSpriteMapperInitialValues} [initialValues] (default: {})
 */
export function extend(
  publicAPI: object,
  model: object,
  initialValues?: IPointSpriteMapperInitialValues
): void;

/**
 * Method use to create a new instance of vtkPointSpriteMapper
 * @param {IPointSpriteMapperInitialValues} [initialValues] for pre-setting some of its content
 */
export function newInstance(
  initialValues?: IPointSpriteMapperInitialValues
): vtkPointSpriteMapper;

/**
 * vtkPointSpriteMapper is a vtkPointGaussianMapper for dense point clouds.
 * It defaults to opaque simple points (scaleFactor 0, emissive off) and adds
 * controls for them: a point size multiplier, round points, point sizes in
 * model units, and a draw limit that shows a prefix of the points without
 * uploading them again, for progressive loading.
 */
export declare const vtkPointSpriteMapper: {
  newInstance: typeof newInstance;
  extend: typeof extend;
};
export default vtkPointSpriteMapper;
