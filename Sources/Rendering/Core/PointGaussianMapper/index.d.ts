import { Nullable, Vector3 } from '../../../types';
import type { Bounds } from '../../../types';
import type { GaussianDepthSorter } from '../../WebGPU/PointGaussianMapper/depthSorter';
import type { vtkWebGPUGaussianPageStorage } from '../../WebGPU/GaussianPageStorage';
import vtkPiecewiseFunction from '../../../Common/DataModel/PiecewiseFunction';
import vtkDataArray from '../../../Common/Core/DataArray';
import vtkMapper, { IMapperInitialValues, IPrimitiveCount } from '../Mapper';
import type vtkOpenGLRenderWindow from '../../OpenGL/RenderWindow';
import type vtkShaderProgram from '../../OpenGL/ShaderProgram';

export type IPointGaussianMapperInitialValues = IMapperInitialValues & {
  scaleArray?: Nullable<string>;
  scaleArrayComponent?: number;
  scaleFunction?: Nullable<vtkPiecewiseFunction>;
  scaleTableSize?: number;
  opacityArray?: Nullable<string>;
  opacityArrayComponent?: number;
  scalarOpacityFunction?: Nullable<vtkPiecewiseFunction>;
  opacityTableSize?: number;
  usePowerOpacity?: boolean;
  scaleFactor?: number;
  splatShaderCode?: Nullable<string>;
  emissive?: boolean;
  boundScale?: number;
  anisotropic?: boolean;
  rotationArray?: Nullable<string>;
  lowpassMatrix?: Vector3;
  alphaCutoff?: number;
  screenDilation?: number;
  screenDilationCompensation?: boolean;
  minimumPixelRadius?: number;
  pointOrder?: Nullable<vtkDataArray>;
  directColorArray?: Nullable<string>;
  coordinateShiftAndScaleEnabled?: boolean;
};

export type PointAttributeName =
  | 'positions'
  | 'colors'
  | 'radius'
  | 'rotation'
  | 'opacity';

export type PointAttributeUpdate = {
  source: vtkDataArray;
  fromMTime: number;
  toMTime: number;
  /** First tuple and tuple count, in the unchanged backing array. */
  ranges: readonly (readonly [number, number])[];
};

/** A fully uploaded indexed snapshot of Float32 RGBA anisotropic splats. */
export type PreparedPointTextures = {
  readonly window: vtkOpenGLRenderWindow;
  readonly context: WebGL2RenderingContext;
  readonly generation: number;
  readonly maximumId: number;
  /** Texture offset and count for each surviving run after hard invalidation. */
  readonly ranges?: readonly (readonly [number, number])[];
  bind(program: vtkShaderProgram): void;
  unbind(): void;
};

export type vtkPointGaussianMapper = vtkMapper & {
  /**
   * Bind caller-owned textures for the current pointOrder. The caller keeps
   * them alive, validates the ids, and publishes both together before paint.
   * Pass null to draw the input data again, which uploads it in full.
   */
  setPreparedPointTextures(textures: PreparedPointTextures | null): void;
  getPreparedPointTextures(): PreparedPointTextures | null;

  /**
   * Record complete in-place edits after calling each source's modified().
   * Indexed rendering can upload only these tuples when a complete history
   * connects its last upload to the current source modification time.
   * History is bounded to 64 updates per attribute. Unrecorded modifications,
   * replaced arrays, layout changes and context restoration upload in full.
   * This records upload history only; it does not modify the source arrays.
   * Pass null to clear history. The colors source is directColorArray.
   */
  setPointAttributeUpdateRanges(
    updates: Partial<Record<PointAttributeName, PointAttributeUpdate>> | null
  ): boolean;

  /** Complete combined tuple ranges for a source interval, or null on a gap. */
  getPointAttributeUpdateRanges(
    name: PointAttributeName,
    source: vtkDataArray,
    fromMTime: number,
    toMTime: number
  ): [number, number][] | null;

  /** Get whether automatic position-buffer shift and scale are enabled. */
  getCoordinateShiftAndScaleEnabled(): boolean;

  /**
   * Enable automatic position-buffer shift and scale (default true). Disable
   * only for already origin-relative Float32 positions whose precision is
   * managed by the caller. Keeping raw storage enables indexed subrange
   * uploads without repacking the complete position array.
   */
  setCoordinateShiftAndScaleEnabled(enabled: boolean): boolean;

  /** Get the optional point-data Float32 RGBA source. */
  getDirectColorArray(): Nullable<string>;

  /**
   * Use a named four-component Float32 point-data array directly as RGBA,
   * bypassing scalar mapping and byte conversion while scalar visibility is on.
   * Without such an array, or when some point has no tuple, an error is logged
   * once and nothing is drawn until this is corrected.
   * RGB values retain their floating-point range. The caller supplies color
   * space and composition policy; normalized targets need premultiplied alpha
   * to preserve color range before blending. OpacityArray, when specified,
   * replaces this array's alpha as with ordinary mapped colors.
   * VTK C++ reaches direct colors through the DIRECT_SCALARS color mode,
   * which converts them to bytes.
   * This vtk.js extension defaults to null, preserving mapped color behavior.
   */
  setDirectColorArray(name: Nullable<string>): boolean;

  /**
   * Get the optional order of topology-free Gaussian splats.
   */
  getPointOrder(): Nullable<vtkDataArray>;

  /**
   * Draw the listed input point ids in order. The array must have one component
   * and Uint32Array storage; subsets and repeated ids are allowed. In splat
   * mode, the input must have no verts cells. For any other array or input an
   * error is logged once and nothing is drawn until this is corrected. Point
   * attributes remain resident in GPU textures, so changing only this array
   * uploads only the order.
   * Call modified() after editing the array in place. Hardware selection
   * returns input point ids. Ignored for simple points (scaleFactor zero).
   * This vtk.js extension does not sort points or select a blending policy.
   * VTK C++ draws the points listed by the verts cell array instead; here
   * only the order is uploaded when it changes.
   * Default is null, which uses the ordinary attribute-buffer rendering path.
   */
  setPointOrder(pointOrder: Nullable<vtkDataArray>): boolean;

  /**
   * Draw splats from caller-owned WebGPU page storage. The caller writes the
   * tuples, owns allocation and release, and rewrites pages after a storage
   * generation change. Tuples carry their own colour and opacity, and the
   * scale factor, bound scale, low-pass filter, actor transform and property
   * opacity still apply. The input data is ignored while set. OpenGL views
   * ignore it. Pass null to return to the input data.
   */
  setPreparedPointPages(pages: PreparedPointPages | null): void;
  getPreparedPointPages(): PreparedPointPages | null;

  /**
   * Get the number of points, and of the cells of a vtkPolyData input. With
   * prepared pages, the points are those of their order or ranges.
   */
  getPrimitiveCount(): IPrimitiveCount;

  /**
   * Get the name of the point data array that scales the splats.
   */
  getScaleArray(): Nullable<string>;

  /**
   * Set the name of the point data array that scales the splats. Each value,
   * after the optional scale function, is a splat's standard deviation before
   * the scale factor. With anisotropic splats the array must have three
   * components, one standard deviation per axis. Default is null: every
   * splat has a standard deviation of one.
   * @param {Nullable<String>} scaleArray
   */
  setScaleArray(scaleArray: Nullable<string>): boolean;

  /**
   * Get the component of the scale array to use.
   */
  getScaleArrayComponent(): number;

  /**
   * Set the component of the scale array to use. A single-component array
   * always uses its only component, a fractional component rounds down, and
   * one outside the tuple uses the tuple magnitude. Ignored for anisotropic
   * splats. Default is 0.
   * @param {Number} scaleArrayComponent
   */
  setScaleArrayComponent(scaleArrayComponent: number): boolean;

  /**
   * Get the optional function that maps scale array values.
   */
  getScaleFunction(): Nullable<vtkPiecewiseFunction>;

  /**
   * Set an optional function that maps scale array values to standard
   * deviations. It is sampled over its own range into a table of
   * scaleTableSize entries, and values outside that range clamp to its ends.
   * Only used with a scale array, and not for anisotropic splats.
   * @param {Nullable<vtkPiecewiseFunction>} scaleFunction
   */
  setScaleFunction(scaleFunction: Nullable<vtkPiecewiseFunction>): boolean;

  /**
   * Get the number of samples taken from the scale function.
   */
  getScaleTableSize(): number;

  /**
   * Set the number of samples taken from the scale function. Default is 1024.
   * @param {Number} scaleTableSize
   */
  setScaleTableSize(scaleTableSize: number): boolean;

  /**
   * Get the name of the point data array that sets the opacities.
   */
  getOpacityArray(): Nullable<string>;

  /**
   * Set the name of the point data array that sets each point's opacity, in
   * place of the alpha of its colour. Values are mapped through the optional
   * scalar opacity function. With WebGPU power opacity, mapped values feed
   * the kernel and property opacity scales its resulting alpha. Otherwise
   * property opacity scales the mapped values. An array with values below
   * one makes the prop translucent unless it is emissive. Default is null.
   * @param {Nullable<String>} opacityArray
   */
  setOpacityArray(opacityArray: Nullable<string>): boolean;

  /**
   * Get the component of the opacity array to use.
   */
  getOpacityArrayComponent(): number;

  /**
   * Set the component of the opacity array to use, with the same rules as
   * scaleArrayComponent. Default is 0.
   * @param {Number} opacityArrayComponent
   */
  setOpacityArrayComponent(opacityArrayComponent: number): boolean;

  /**
   * Get the optional function that maps opacity array values.
   */
  getScalarOpacityFunction(): Nullable<vtkPiecewiseFunction>;

  /**
   * Set an optional function that maps opacity array values to opacities,
   * sampled like the scale function. Only used with an opacity array.
   * @param {Nullable<vtkPiecewiseFunction>} scalarOpacityFunction
   */
  setScalarOpacityFunction(
    scalarOpacityFunction: Nullable<vtkPiecewiseFunction>
  ): boolean;

  /**
   * Get the number of samples taken from the scalar opacity function.
   */
  getOpacityTableSize(): number;

  /**
   * Set the number of samples taken from the scalar opacity function.
   * Default is 1024.
   * @param {Number} opacityTableSize
   */
  setOpacityTableSize(opacityTableSize: number): boolean;

  /**
   * Get the factor applied to every splat's standard deviation.
   */
  getScaleFactor(): number;

  /**
   * Set the factor applied to every splat's standard deviation, after the
   * scale function. Zero draws simple points of the actor point size, one
   * vertex per point, instead of splats. Default is 1.
   * @param {Number} scaleFactor
   */
  setScaleFactor(scaleFactor: number): boolean;

  /**
   * Get the fragment shader code that shades the splats.
   */
  getSplatShaderCode(): Nullable<string>;

  /**
   * Set fragment shader code that replaces the default Gaussian falloff of
   * the splats. It replaces the //VTK::Color::Impl tag, so start the code
   * with that tag to keep the default colouring. It can read and modify
   * `opacity`, `diffuseColor` and `ambientColor`, and read
   * `offsetVCVSOutput`, the offset from the splat centre in standard
   * deviations. Non-emissive splats with custom code render as opaque
   * geometry unless an opacity makes them translucent, so code that fades
   * `opacity` also needs, for example, the actor forced translucent. Not
   * used for simple points. Default is null.
   * @param {Nullable<String>} splatShaderCode
   */
  setSplatShaderCode(splatShaderCode: Nullable<string>): boolean;

  /**
   * Get whether points and splats emit light.
   */
  getEmissive(): boolean;

  /**
   * Set whether points and splats emit light. Emissive points blend
   * additively and write no depth. They render with the opaque geometry, in
   * actor order, so add their actors after the opaque ones: opaque geometry
   * drawn after them covers them even where it is behind them. A property
   * opacity below one, or an actor forced translucent, makes them ordinary
   * translucent geometry; an opacity array, or an actor forced opaque, dims
   * them and keeps them additive. When false, simple points and splats with
   * custom shader code render as opaque geometry, and splats with the
   * default Gaussian falloff, like anything with an opacity below one,
   * render as translucent geometry. Default is true.
   * @param {Boolean} emissive
   */
  setEmissive(emissive: boolean): boolean;

  /** Get whether WebGPU splats use finite-support power opacity. */
  getUsePowerOpacity(): boolean;

  /**
   * Enable finite-support power opacity for WebGPU splats. Opacity above one
   * amplifies the Gaussian falloff, up to a supported opacity of 1000. Actor
   * opacity scales the resulting alpha. The kernel sets its own bounds.
   * Applies to input opacity values or direct Float32 alpha, including
   * prepared tuple opacity. Default is false. Has no effect on point sprites
   * or OpenGL.
   */
  setUsePowerOpacity(usePowerOpacity: boolean): boolean;

  /**
   * Get the half extent of each splat's quad, in standard deviations.
   */
  getBoundScale(): number;

  /**
   * Set the half extent of each splat's quad, in standard deviations. The
   * default of 3 contains the visible part of a Gaussian. Custom splat
   * shader code that draws a smaller shape can lower it to shade fewer
   * fragments. Default is 3. The WebGPU power opacity kernel sets its own bounds.
   * @param {Number} boundScale
   */
  setBoundScale(boundScale: number): boolean;

  /**
   * Get whether splats are anisotropic.
   */
  getAnisotropic(): boolean;

  /**
   * Set whether splats are anisotropic 3D Gaussians: stretched by the three
   * components of the scale array and oriented by the rotation array.
   * Default is false.
   * @param {Boolean} anisotropic
   */
  setAnisotropic(anisotropic: boolean): boolean;

  /**
   * Get the name of the point data array that orients anisotropic splats.
   */
  getRotationArray(): Nullable<string>;

  /**
   * Set the name of the point data array that orients anisotropic splats.
   * Each tuple is a quaternion with the real part first. Default is null:
   * unrotated.
   * @param {Nullable<String>} rotationArray
   */
  setRotationArray(rotationArray: Nullable<string>): boolean;

  /**
   * Get the low-pass filter added to the projected splat covariance.
   */
  getLowpassMatrix(): Vector3;

  /**
   * Get a reference to the low-pass filter added to the projected splat
   * covariance.
   */
  getLowpassMatrixByReference(): Vector3;

  /**
   * Set a low-pass filter added to each splat's projected 2D covariance,
   * for example to keep splats at least a pixel wide. The symmetric matrix
   * [a b; b c] is given as (a, b, c), in squared normalized device
   * coordinates: a variance of v square pixels in a view of W by H pixels
   * is (4v / W^2, 0, 4v / H^2). Default is (0, 0, 0).
   * @param {Number} a
   * @param {Number} b
   * @param {Number} c
   */
  setLowpassMatrix(a: number, b: number, c: number): boolean;

  /**
   * Set a low-pass filter added to each splat's projected 2D covariance.
   * @param {Vector3} lowpassMatrix
   */
  setLowpassMatrix(lowpassMatrix: Vector3): boolean;

  /**
   * Set the low-pass filter from an array, copying its values.
   * @param {Vector3} lowpassMatrix
   */
  setLowpassMatrixFrom(lowpassMatrix: Vector3): boolean;

  /** Get the alpha below which WebGPU splat fragments are discarded. */
  getAlphaCutoff(): number;

  /**
   * Discard WebGPU splat fragments whose alpha is below this value, and
   * shrink each splat's quad to the radius where its alpha reaches it, never
   * beyond the bound scale. Splats whose peak alpha is below the cutoff draw
   * nothing. 1 / 255 matches the precision of 8-bit output. Default is 0,
   * which keeps the bound scale for every splat. Has no effect on point
   * sprites or OpenGL.
   * @param {Number} alphaCutoff
   */
  setAlphaCutoff(alphaCutoff: number): boolean;

  /** Get the screen-space variance added to WebGPU splats, in square pixels. */
  getScreenDilation(): number;

  /**
   * Add a variance, in square pixels, to each WebGPU splat's projected
   * covariance, so splats smaller than a pixel are filtered rather than
   * aliased. 0.3 is the usual value. Default is 0. Has no effect on point
   * sprites or OpenGL.
   * This vtk.js extension is the low-pass matrix in pixel units, so it does
   * not depend on the view size: v square pixels in a view of W by H pixels
   * equal a low-pass matrix of (4v / W^2, 0, 4v / H^2). Both are added when
   * both are set.
   * @param {Number} screenDilation
   */
  setScreenDilation(screenDilation: number): boolean;

  /** Get whether screen dilation preserves each splat's integrated opacity. */
  getScreenDilationCompensation(): boolean;

  /**
   * Scale each splat's opacity by the ratio of its projected footprint area
   * before and after screen dilation, so dilation filters small splats
   * instead of thickening them. Does not apply to power opacity. Default is
   * true.
   * @param {Boolean} screenDilationCompensation
   */
  setScreenDilationCompensation(screenDilationCompensation: boolean): boolean;

  /** Get the projected radius, in pixels, below which splats are skipped. */
  getMinimumPixelRadius(): number;

  /**
   * Skip WebGPU splats whose drawn quad has a half extent smaller than this
   * many pixels. Default is 0.
   * @param {Number} minimumPixelRadius
   */
  setMinimumPixelRadius(minimumPixelRadius: number): boolean;

  /**
   * Point Gaussians always colour each point from a single colour, so they
   * never use texture colouring.
   */
  canUseTextureMapForColoring(): boolean;

  /**
   * Not supported: the point buffers carry no custom attributes. Logs a
   * warning and returns false.
   * @param {String[]} customShaderAttributes
   */
  setCustomShaderAttributes(customShaderAttributes: string[]): boolean;
};

/**
 * Splats a WebGPU view draws from caller-written page storage instead of the
 * input data. Supply ranges or a CPU order. When GPU sorting is enabled,
 * supply ranges and optionally a CPU order for fallback.
 */
export type PreparedPointPages = {
  readonly storage: vtkWebGPUGaussianPageStorage;
  /**
   * Flat Uint32 [page, firstTuple, count] triples, drawn in sequence as
   * instance ranges or globally sorted when gpuSort is enabled. Replace
   * the array to change the ranges. The compute path uploads compact ranges.
   */
  readonly ranges?: Uint32Array;
  /**
   * Opt in to stable, farthest-first order across this actor's ranges.
   * Requires ranges and a WebGPU ForwardPass. Source-over translucency uses
   * the result for compositing. Replace this object to change its settings.
   */
  readonly gpuSort?: {
    /**
     * Maximum bytes of one sort workspace for this mapper, including its
     * output. Default 64 MiB. While a workspace grows, the previous one stays
     * alive until the new one has produced an order, so the transient total
     * can reach the sum of the two.
     */
    readonly maxScratchBytes?: number;
    /**
     * Borrowed, ready workspace. The caller owns and releases it. It holds
     * one order, so prepare one per actor and renderer.
     */
    readonly preparedSorter?: GaussianDepthSorter;
    /**
     * Sort by 16 or 24 bits of the eye distance instead of its exact value:
     * four or six radix passes over 8-byte items instead of fourteen over
     * 12-byte items. Distances are quantized over the camera's view, from
     * half the near clipping distance to twice the far plane's corners.
     * Splats closer together than one step keep caller order. Default
     * undefined: exact order.
     */
    readonly keyBits?: 16 | 24;
    /**
     * The nearest and farthest eye distances that quantized keys cover,
     * instead of the range derived from the camera's clipping range. For a
     * camera with an explicit projection matrix, whose clipping range does
     * not describe the view. Splats outside it share its first or last key.
     */
    readonly distanceRange?: [number, number];
    /**
     * How quantized keys divide the distance range: 'log' gives every
     * distance the same relative precision, 'reciprocal' is finer near the
     * eye. Default 'log'.
     */
    readonly keyMapping?: 'log' | 'reciprocal';
    /**
     * Keep the last order until the eye has moved by this fraction of the
     * distance to the nearest splat measured at that sort. A positive value
     * reads that distance back to the CPU after each sort. Changes to the
     * ranges or pages always re-sort. Default 0: re-sort on any eye
     * translation, without a readback.
     */
    readonly resortDistance?: number;
    /**
     * Called on failure, when the mapper can use a caller-supplied CPU order.
     * A failed sort workspace stays failed for this object; publish a new
     * gpuSort object to start a new one.
     */
    readonly onFallback?: (reason: string) => void;
  };
  /**
   * One-component Uint32 storage slots (page * pageTupleCount + tuple) in
   * draw order. Only a changed order or allocation is uploaded; call
   * modified() after editing it in place.
   */
  readonly order?: vtkDataArray;
  /**
   * One opacity in [0, 1] per range, multiplied into the alpha of the
   * range's splats. Requires ranges. Ranges that share a page must share
   * their value. Replace the array to change the values; with the same
   * ranges and gpuSort objects, that uploads sixteen bytes per page and
   * neither rewrites tuples nor sorts again.
   */
  readonly rangeOpacities?: Float32Array;
  /** Prop bounds; without them the prop has no bounds. */
  readonly bounds?: Bounds;
};

/**
 * Method use to decorate a given object (publicAPI+model) with
 * vtkPointGaussianMapper characteristics.
 *
 * @param publicAPI object on which methods will be bounds (public)
 * @param model object on which data structure will be bounds (protected)
 * @param {IPointGaussianMapperInitialValues} [initialValues] (default: {})
 */
export function extend(
  publicAPI: object,
  model: object,
  initialValues?: IPointGaussianMapperInitialValues
): void;

/**
 * Method use to create a new instance of vtkPointGaussianMapper
 * @param {IPointGaussianMapperInitialValues} [initialValues] for pre-setting some of its content
 */
export function newInstance(
  initialValues?: IPointGaussianMapperInitialValues
): vtkPointGaussianMapper;

/**
 * vtkPointGaussianMapper draws each point of a vtkPolyData as a Gaussian
 * splat, or as a simple point when the scale factor is zero, without needing
 * cells. When the polydata has verts cells, only the points they reference
 * are drawn. It matches VTK's vtkPointGaussianMapper: splats are sized by a
 * scale array through an optional piecewise function, their opacity can come
 * from an opacity array, custom fragment shader code can draw other shapes,
 * and anisotropic splats render 3D Gaussian splatting data from scale and
 * rotation arrays. Point Gaussians are unlit. By default the splats emit
 * light; see setEmissive for how that orders them with other geometry.
 * Splats do not support actors in the DISPLAY coordinate system.
 *
 * Hardware selection returns point ids, and for cells the ids of the verts
 * cells that draw the points, or the point ids when there are no verts cells.
 */
export declare const vtkPointGaussianMapper: {
  newInstance: typeof newInstance;
  extend: typeof extend;
};
export default vtkPointGaussianMapper;
