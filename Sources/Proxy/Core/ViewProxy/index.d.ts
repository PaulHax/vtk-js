import { vtkActor } from '../../../Rendering/Core/Actor';
import { vtkAbstractRepresentationProxy } from '../AbstractRepresentationProxy';
import { Vector3, Vector4 } from '../../../types';
import { vtkCamera } from '../../../Rendering/Core/Camera';
import { vtkRenderWindowInteractor } from '../../../Rendering/Core/RenderWindowInteractor';
import { vtkInteractorStyle } from '../../../Rendering/Core/InteractorStyle';
import { vtkSubscription, vtkObject } from '../../../interfaces';
import { vtkRenderer } from '../../../Rendering/Core/Renderer';
import { vtkRenderWindow } from '../../../Rendering/Core/RenderWindow';
import { vtkOpenGLRenderWindow } from '../../../Rendering/OpenGL/RenderWindow';
import { vtkWebGPURenderWindow } from '../../../Rendering/WebGPU/RenderWindow';
import { VtkProxy } from '../../../macros';

export interface vtkViewProxy extends VtkProxy {
  setPresetToInteractor3D(nameOrDefinitions: string | object): boolean;
  setPresetToInteractor2D(nameOrDefinitions: string | object): boolean;

  setOrientationAxesType(type: string): void;
  setOrientationAxesVisibility(visible: boolean): boolean;
  registerOrientationAxis(name: string, actor: vtkActor): void;
  unregisterOrientationAxis(name: string): void;
  listOrientationAxis(): string[];
  setPresetToOrientationAxes(nameOrDefinitions: string | object): boolean;

  setContainer(container: HTMLElement | null): void;
  /**
   * Fit the view to its container and render it. A new size is drawn before the
   * browser paints, unless the view is animating: its next frame draws it then.
   */
  resize(): void;
  renderLater(): void;
  render(blocking?: boolean): void;
  resetCamera(): void;

  addRepresentation(representation: vtkAbstractRepresentationProxy): void;
  removeRepresentation(representation: vtkAbstractRepresentationProxy): void;

  captureImage(opts?: { format?: string } & object): Promise<string>;
  openCaptureImage(target?: string): Promise<void>;

  // TODO corner annotations

  setBackground(color: Vector3 | Vector4): boolean;
  getBackground(): Vector3 | Vector4;

  setAnimation(enable: boolean, requester?: vtkObject): void;

  updateOrientation(
    axisIndex: 0 | 1 | 2,
    orientation: -1 | 1,
    viewUp: Vector3,
    animateSteps?: number
  ): Promise<void>;
  moveCamera(
    focalPoint: Vector3,
    position: Vector3,
    viewUp: Vector3,
    animateSteps?: number
  ): Promise<void>;

  resetOrientation(animateSteps?: number): void;
  rotate(angle: number): void;

  focusTo(focalPoint: Vector3): void;

  getCamera(): vtkCamera;
  getAnnotationOpacity(): number;
  getContainer(): HTMLElement | null | undefined;
  // getCornerAnnotation
  getInteractor(): vtkRenderWindowInteractor;
  getInteractorStyle2D(): vtkInteractorStyle;
  getInteractorStyle3D(): vtkInteractorStyle;
  getApiSpecificRenderWindow(): vtkOpenGLRenderWindow | vtkWebGPURenderWindow;
  getOrientationAxesType(): string;
  getPresetToOrientationAxes(): string;
  getRenderer(): vtkRenderer;
  getRenderWindow(): vtkRenderWindow;
  getRepresentations(): vtkAbstractRepresentationProxy[];
  getUseParallelRendering(): boolean;
  getDisableAnimation(): boolean;
  setDisableAnimation(disabled: boolean): boolean;
  getResetCameraOnFirstRender(): boolean;

  onResize(
    cb: (size: { width: number; height: number }) => void
  ): vtkSubscription;
  invokeResize(size: { width: number; height: number }): void;

  // TODO proxy property mappings
}

export interface IViewProxyInitialValues {
  annotationOpacity?: number;
  /**
   * The axis that the camera looks along: 0 for X, 1 for Y or 2 for Z.
   */
  axis?: number;
  disableAnimation?: boolean;
  /**
   * The side of the focal point that the camera is on: 1 for the positive end
   * of the axis, -1 for the negative one.
   */
  orientation?: number;
  orientationAxesType?: string;
  presetToOrientationAxes?: any;
  resetCameraOnFirstRender?: boolean;
  /**
   * The view-up of the camera as three numbers. It must not be parallel to the
   * axis.
   */
  viewUp?: ArrayLike<number>;
}

export function newInstance(
  initialValues?: IViewProxyInitialValues
): vtkViewProxy;

declare const vtkViewProxy: {
  newInstance: typeof newInstance;
  extend: (
    publicAPI: object,
    model: object,
    initialValues?: IViewProxyInitialValues
  ) => void;
};

export default vtkViewProxy;
