import macro from 'vtk.js/Sources/macros';
import vtkRenderPass from 'vtk.js/Sources/Rendering/SceneGraph/RenderPass';
import vtkWebGPURenderEncoder from 'vtk.js/Sources/Rendering/WebGPU/RenderEncoder';
import { createSurfaceDepth } from './surfaceDepth';

// This pass is opt-in. Callers supply the draw order within a mapper, and
// renderer traversal order determines composition between translucent actors.
function vtkWebGPUSourceOverTranslucentPass(publicAPI, model) {
  model.classHierarchy.push('vtkWebGPUSourceOverTranslucentPass');

  let surfaceActor = null;
  let surfaceRenderer = null;
  let surfaceDepth = null;
  function releaseSurfaceDepth() {
    surfaceDepth?.release();
    surfaceDepth = null;
  }
  publicAPI.setDepthSurface = (renderer, actor) => {
    surfaceRenderer = actor ? renderer : null;
    surfaceActor = actor;
    if (!actor) releaseSurfaceDepth();
  };

  publicAPI.traverse = (renNode, viewNode, resolveColor = true) => {
    if (model.deleted) return;

    const depth = model.depthTextureView;
    const color = model.colorAttachmentTextureView ?? model.colorTextureView;
    const samples = color.getTexture().getSampleCount();
    const colorFormat = color.getTexture().getFormat();
    const depthFormat = depth.getTexture().getFormat();
    const key = `source-over:${samples}:${colorFormat}:${depthFormat}`;

    let encoder = model.encoder;
    if (encoder?.getPipelineHash() !== key) {
      encoder = vtkWebGPURenderEncoder.newInstance({
        label: 'source-over translucent',
        preserveDrawOrder: true,
      });
      encoder.setPipelineHash(key);
      encoder.setPipelineSettings({
        primitive: { cullMode: 'none' },
        multisample: { count: samples },
        depthStencil: {
          depthWriteEnabled: false,
          depthCompare: 'greater-equal',
          format: depthFormat,
        },
        fragment: {
          targets: [
            {
              format: colorFormat,
              blend: {
                color: {
                  srcFactor: 'src-alpha',
                  dstFactor: 'one-minus-src-alpha',
                },
                alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
              },
            },
          ],
        },
      });
      const description = encoder.getDescription();
      description.depthStencilAttachment.depthLoadOp = 'load';
      model.encoder = encoder;
    }
    encoder.setColorTextureView(0, color);
    if (samples > 1) {
      encoder.setResolveTextureView(
        0,
        resolveColor ? model.colorTextureView : null
      );
    }
    encoder.setDepthTextureView(depth);
    encoder.attachTextureViews();
    if (samples > 1) {
      // A later renderer may load the same attachment for another viewport
      // or layer. Keep the samples as well as the resolved result.
      const attachment = encoder.getDescription().colorAttachments[0];
      if (!resolveColor) delete attachment.resolveTarget;
      attachment.storeOp = 'store';
    }

    // This pass draws onto opaque color, so exposing it as a sampled
    // texture to a translucent material would create a feedback loop.
    renNode.setOpaqueColorTextureView(null);
    publicAPI.setCurrentOperation('translucentPass');
    renNode.setRenderEncoder(encoder);
    const surface =
      renNode.getRenderable() === surfaceRenderer &&
      renNode.getViewNodeFor(surfaceActor);
    if (
      surface &&
      surfaceActor.getNestedVisibility() &&
      !surfaceActor.getIsOpaque()
    ) {
      if (samples !== 1)
        throw new Error(
          'Depth-split translucency requires single-sample scene depth.'
        );
      const scene = depth.getTexture();
      const device = viewNode.getDevice();
      if (
        !surfaceDepth ||
        surfaceDepth.device !== device ||
        surfaceDepth.width !== scene.getWidth() ||
        surfaceDepth.height !== scene.getHeight() ||
        surfaceDepth.format !== depthFormat ||
        surfaceDepth.colorFormat !== colorFormat
      ) {
        releaseSurfaceDepth();
        surfaceDepth = createSurfaceDepth(device, scene, colorFormat);
      }
      surfaceDepth.render(
        publicAPI,
        renNode,
        viewNode,
        surface,
        scene,
        encoder
      );
      return;
    }
    renNode.traverse(publicAPI);
  };

  publicAPI.releaseGraphicsResources = () => {
    releaseSurfaceDepth();
    model.encoder = null;
    model.colorTextureView = null;
    model.colorAttachmentTextureView = null;
    model.depthTextureView = null;
  };
}

export function extend(publicAPI, model, initialValues = {}) {
  Object.assign(
    model,
    {
      encoder: null,
      colorTextureView: null,
      colorAttachmentTextureView: null,
      depthTextureView: null,
    },
    initialValues
  );
  vtkRenderPass.extend(publicAPI, model, initialValues);
  macro.setGet(publicAPI, model, [
    'colorTextureView',
    'colorAttachmentTextureView',
    'depthTextureView',
  ]);
  vtkWebGPUSourceOverTranslucentPass(publicAPI, model);
}

export const newInstance = macro.newInstance(
  extend,
  'vtkWebGPUSourceOverTranslucentPass'
);
export default { newInstance, extend };
