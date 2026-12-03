import {
  IRenderPassInitialValues,
  vtkRenderPass,
} from '../../SceneGraph/RenderPass';
import vtkWebGPURenderer from '../Renderer';
import vtkWebGPURenderWindow from '../RenderWindow';
import vtkWebGPUTextureView from '../TextureView';

export interface vtkWebGPUSourceOverTranslucentPass extends Omit<
  vtkRenderPass,
  'traverse'
> {
  traverse(
    renderer: vtkWebGPURenderer,
    view?: vtkWebGPURenderWindow,
    resolveColor?: boolean
  ): void;
  setColorTextureView(view: vtkWebGPUTextureView): boolean;
  setColorAttachmentTextureView(view: vtkWebGPUTextureView): boolean;
  setDepthTextureView(view: vtkWebGPUTextureView): boolean;
  releaseGraphicsResources(): void;
}

export function extend(
  publicAPI: object,
  model: object,
  initialValues?: IRenderPassInitialValues
): void;

export function newInstance(
  initialValues?: IRenderPassInitialValues
): vtkWebGPUSourceOverTranslucentPass;

export declare const vtkWebGPUSourceOverTranslucentPass: {
  newInstance: typeof newInstance;
  extend: typeof extend;
};
export default vtkWebGPUSourceOverTranslucentPass;
