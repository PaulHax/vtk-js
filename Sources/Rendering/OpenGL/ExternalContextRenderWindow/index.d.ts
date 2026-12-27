import vtkOpenGLRenderWindow, {
  IOpenGLRenderWindowInitialValues,
} from '../RenderWindow';

export interface IExternalContextRenderWindowInitialValues extends IOpenGLRenderWindowInitialValues {
  autoClear?: boolean;
}

export type ExternalRenderCallback = () => void;

/**
 * GL state the host declares so vtk.js does not have to query it.
 *
 * All other state is reset with blind writes, because most gl.getParameter
 * calls make the calling thread wait for the GPU process.
 */
export interface IHostGLState {
  /**
   * The framebuffer bound when renderExternal() is called (null for the
   * default framebuffer). When omitted, vtk.js falls back to querying
   * FRAMEBUFFER_BINDING.
   */
  framebuffer?: WebGLFramebuffer | null;

  /**
   * The draw-buffer list of that framebuffer. vtk.js draws into the first color
   * attachment only, and renderExternal() applies this list again at its end.
   * When omitted and framebuffer is non-null, vtk.js falls back to querying
   * DRAW_BUFFERi.
   */
  drawBuffers?: GLenum[];
}

export interface vtkExternalContextRenderWindow extends vtkOpenGLRenderWindow {
  /** The context of the host, or null before the window is initialized. */
  getContext(): WebGL2RenderingContext | null;

  /**
   * Reset vtk.js render state and render into the host-owned WebGL2 context.
   * Call this from the host's render loop.
   *
   * Contract with the host:
   * - On entry, nothing is assumed: every piece of GL state vtk.js depends
   *   on is force-set (blind writes, no save). Pass hostState to also avoid
   *   the framebuffer queries.
   * - On exit, GL state is left as vtk.js used it (CCW front faces, vtk
   *   blend/depth state, program and VAO cleared). The host must re-establish
   *   its own state before its next draw. State-tracking hosts already do:
   *   MapLibre/Mapbox invalidate their tracker after every custom-layer
   *   render, three.js exposes resetState() for the same purpose.
   * - Scissor is the one exception: SCISSOR_TEST is disabled and the box
   *   restored to the full drawing buffer, the same GL defaults entry sets.
   *   Renderer clears narrow the box to the renderer's viewport rect, and a
   *   leaked scissor clips the host rather than the host's tracker (MapLibre
   *   tracks no scissor value, so invalidating cannot restore one).
   *
   * A selection (a hardware selector, or a widget manager on a mouse move)
   * draws at once, also between two host frames. It keeps the framebuffer of
   * the host and its contents, but for the other GL state the same contract
   * holds, as it does for releaseGraphicsResources() and delete(). MapLibre and
   * Mapbox also invalidate their tracker at the start of every frame; a host
   * that does not must do so after these calls.
   */
  renderExternal(hostState?: IHostGLState): void;

  /**
   * Reset vtk.js GL state and sync size before an external-context render.
   * Called by renderExternal(); exposed for hosts that drive the render pass
   * themselves. Such a host owns the exit side of renderExternal's contract
   * too: renderer clears narrow SCISSOR_TEST to the renderer's rect, and
   * nothing disables it, unbinds the program and VAO or applies the draw
   * buffers of the host's framebuffer again on this path.
   */
  prepareExternalRender(hostState?: IHostGLState): void;

  syncSizeFromCanvas(): boolean;

  /**
   * Redirect vtk-side render requests (interactor renders, widget updates,
   * renderWindow.render()) to the host render loop instead of drawing
   * immediately. The callback should schedule a host repaint that ends up
   * calling renderExternal(). Selections are not redirected.
   */
  setRenderCallback(callback?: ExternalRenderCallback | null): void;

  /**
   * When true, each renderer applies its preserveColorBuffer and
   * preserveDepthBuffer settings. When false, renderer clears leave the host
   * framebuffer contents unchanged.
   *
   * Where the depth is kept, nearer geometry of the host hides the scene. For
   * translucent actors and volumes this takes a copy of the depth buffer in
   * every frame. The first copy of a depth attachment finds out its format,
   * which waits for the GPU and clears the error flag of the context.
   *
   * Firefox copies the depth of a canvas only when the context of the host was
   * created with a stencil buffer. Without a copy, translucent actors and
   * volumes are drawn over the picture of the host.
   */
  setAutoClear(autoClear: boolean): boolean;
  getAutoClear(): boolean;
}

export function extend(
  publicAPI: object,
  model: object,
  initialValues?: IExternalContextRenderWindowInitialValues
): void;

export function newInstance(
  initialValues?: IExternalContextRenderWindowInitialValues
): vtkExternalContextRenderWindow;

export function createFromContext(
  canvas: HTMLCanvasElement,
  gl: WebGL2RenderingContext,
  options?: IExternalContextRenderWindowInitialValues
): vtkExternalContextRenderWindow;

export declare const vtkExternalContextRenderWindow: {
  newInstance: typeof newInstance;
  extend: typeof extend;
  createFromContext: typeof createFromContext;
};
export default vtkExternalContextRenderWindow;
