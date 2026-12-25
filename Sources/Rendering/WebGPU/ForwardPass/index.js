import macro from 'vtk.js/Sources/macros';
import vtkWebGPUFullScreenQuad from 'vtk.js/Sources/Rendering/WebGPU/FullScreenQuad';
import vtkWebGPUOpaquePass from 'vtk.js/Sources/Rendering/WebGPU/OpaquePass';
import vtkWebGPUOrderIndepenentTranslucentPass from 'vtk.js/Sources/Rendering/WebGPU/OrderIndependentTranslucentPass';
import vtkWebGPURenderEncoder from 'vtk.js/Sources/Rendering/WebGPU/RenderEncoder';
import vtkWebGPUVolumePass from 'vtk.js/Sources/Rendering/WebGPU/VolumePass';
import vtkRenderPass from 'vtk.js/Sources/Rendering/SceneGraph/RenderPass';
import vtkWebGPUSampler from 'vtk.js/Sources/Rendering/WebGPU/Sampler';
import vtkWebGPUTextureView from 'vtk.js/Sources/Rendering/WebGPU/TextureView';

const { vtkErrorMacro } = macro;

const MAX_IMAGE_REDUCTION_FACTOR = 4;

// Quotients this close below a whole number are that number, so that a
// factor such as 4 / 3 reduces 200 pixels to 150 and not 151.
const REDUCED_SIZE_TOLERANCE = 1e-6;

const finalBlitFragTemplate = `
//VTK::Mapper::Dec

//VTK::TCoord::Dec

//VTK::RenderEncoder::Dec

//VTK::IOStructs::Dec

@fragment
fn main(
//VTK::IOStructs::Input
)
//VTK::IOStructs::Output
{
  var output: fragmentOutput;

  var texCoord: vec2<i32> =
    vec2<i32>(i32(input.fragPos.x), i32(input.fragPos.y));
  var computedColor: vec4<f32> = clamp(
    textureLoad(opaquePassColorTexture, texCoord, 0),
    vec4<f32>(0.0),
    vec4<f32>(1.0)
  );

  //VTK::RenderEncoder::Impl
  return output;
}
`;

// The final blit of a reduced image.
const magnifyFragTemplate = `
//VTK::Renderer::Dec

//VTK::Mapper::Dec

//VTK::TCoord::Dec

//VTK::RenderEncoder::Dec

//VTK::IOStructs::Dec

@fragment
fn main(
//VTK::IOStructs::Input
)
//VTK::IOStructs::Output
{
  var output: fragmentOutput;

  // Magnify the texels of this renderer linearly to its viewport. The filter
  // reads only texels that the renderer drew.
  let position = (input.fragPos.xy - rendererUBO.viewportOrigin) /
    rendererUBO.viewportSize;
  let texel = rendererUBO.imageOrigin + clamp(
    position * rendererUBO.imageSize,
    vec2<f32>(0.5),
    rendererUBO.imageSize - vec2<f32>(0.5)
  );
  let size = vec2<f32>(textureDimensions(opaquePassColorTexture));
  var computedColor: vec4<f32> = clamp(
    textureSampleLevel(
      opaquePassColorTexture, finalPassSampler, texel / size, 0.0),
    vec4<f32>(0.0),
    vec4<f32>(1.0)
  );

  //VTK::RenderEncoder::Impl
  return output;
}
`;

// The canvas holds premultiplied colors, and so does the color texture, where
// everything is blended over transparent black.
function finalBlitSettings(format, overwrites) {
  const over = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' };
  const target = overwrites
    ? { format }
    : { format, blend: { color: over, alpha: over } };
  return {
    primitive: { cullMode: 'none' },
    fragment: { targets: [target] },
  };
}

// The size of the image a reduction factor renders: the canvas size divided
// by the factor and rounded up, per axis.
function reducedImageSizeOf(canvas, factor) {
  const axis = (size) =>
    factor > 1
      ? Math.max(1, Math.ceil(size / factor - REDUCED_SIZE_TOLERANCE))
      : size;
  return [axis(canvas.width), axis(canvas.height)];
}

const overlap = (a, b) =>
  a.lowerLeftU < b.lowerLeftU + b.usize &&
  b.lowerLeftU < a.lowerLeftU + a.usize &&
  a.lowerLeftV < b.lowerLeftV + b.vsize &&
  b.lowerLeftV < a.lowerLeftV + a.vsize;

// ----------------------------------------------------------------------------

function vtkForwardPass(publicAPI, model) {
  // Set our className
  model.classHierarchy.push('vtkForwardPass');

  // Sets the opaque pass up for a renderer. Post-opaque passes, an in-place
  // translucent pass and a next draw that continues in the same color texture
  // need the opaque color samples as well as the resolved texture. Without
  // them, the pass can discard its samples.
  function prepareOpaquePass(renderer, clearsColor, nextDrawContinues) {
    const postOpaquePasses = publicAPI.getPostOpaquePasses(renderer);
    const usesColorAttachment =
      !!model.translucentPass?.setColorAttachmentTextureView;
    // An opaque pass without the method may discard its samples in every draw
    const keepsSamples =
      !!model.opaquePass.setPreserveMultisampledColor &&
      (usesColorAttachment || postOpaquePasses.length > 0 || nextDrawContinues);
    model.opaquePass.setPreserveMultisampledColor?.(keepsSamples);
    model.opaquePass.setClearColor?.(clearsColor);
    return { postOpaquePasses, usesColorAttachment, keepsSamples };
  }

  // this pass implements a forward rendering pipeline
  // if both volumes and opaque geometry are present
  // it will mix the two together by capturing a zbuffer
  // first
  publicAPI.traverse = (viewNode, parent = null) => {
    if (model.deleted) {
      return;
    }

    // we just render our delegates in order
    model._currentParent = parent;

    const parentCaptures = !!parent?.getCaptureDelegateOutput?.();

    // build
    publicAPI.setCurrentOperation('buildPass');
    viewNode.traverse(publicAPI);

    if (!model.opaquePass) {
      model.opaquePass = vtkWebGPUOpaquePass.newInstance();
    }

    const renderWindow = viewNode.getRenderable();
    const numlayers = renderWindow.getNumberOfLayers();
    const renderables = renderWindow.getRenderersByReference();

    // iterate over renderers
    const renderers = viewNode.getChildren();
    const isMultisampled = (viewNode.getMultiSample?.() ?? 1) > 1;
    const isReduced = viewNode
      .getActiveRenderScale?.()
      .some((scale) => scale !== 1);
    let startsEmpty = true;
    // The last renderer, whose blit is still due, and its canvas area
    let lastNode = null;
    let lastArea = null;
    // The canvas areas where the color texture shows an opaque background, each
    // with its rectangle on the canvas and, in a reduced image, in the texture.
    // Rounding can make two overlap in one of them only. In a reduced image, only
    // renderers of the same area are above such a background.
    const backgrounds = new Map();
    for (let i = 0; i < numlayers; i++) {
      for (let index = 0; index < renderers.length; index++) {
        const ren = renderables[index];
        if (ren.getDraw() && ren.getLayer() === i) {
          const renNode = renderers[index];
          // check for both opaque and volume actors
          model.opaqueActorCount = 0;
          model.translucentActorCount = 0;
          model.volumes = [];
          publicAPI.setCurrentOperation('queryPass');

          renNode.traverse(publicAPI);

          publicAPI.setCurrentOperation('cameraPass');
          renNode.traverse(publicAPI);

          // The color texture collects the renderers of a frame. It starts
          // transparent, so that an overlay shows no earlier frame where nothing
          // is drawn.
          // The blit of a reduced image stretches the whole pixels of a renderer
          // over its viewport. This would move other renderers in the texture,
          // unless they have the same area or an opaque background covers them.
          const canvasArea = renNode.getYInvertedTiledSizeAndOrigin();
          const area = Object.values(canvasArea).join();
          const coversOthers =
            !ren.getTransparent() &&
            !ren.getTexturedBackground() &&
            !renNode.getSuppressClear();
          const clearsColor =
            startsEmpty ||
            (isReduced &&
              !coversOthers &&
              area !== lastArea &&
              !backgrounds.has(area));
          if (clearsColor) {
            backgrounds.clear();
          }
          if (coversOthers) {
            const areas = isReduced
              ? [canvasArea, renNode.getScaledYInvertedTiledSizeAndOrigin()]
              : [canvasArea];
            backgrounds.forEach((others, key) => {
              if (areas.some((own, i) => overlap(own, others[i]))) {
                backgrounds.delete(key);
              }
            });
            backgrounds.set(area, areas);
          }
          // The blit of a renderer repeats the one before it if both have the
          // same area in the same texture, and must not blend that one twice.
          // Pre-opaque passes can use the canvas. For them, both are made where an
          // opaque background hides the repetition.
          const preOpaquePasses = publicAPI.getPreOpaquePasses(ren);
          if (
            lastNode &&
            (clearsColor ||
              area !== lastArea ||
              (preOpaquePasses.length > 0 && backgrounds.has(area)))
          ) {
            publicAPI.finalPass(viewNode, lastNode);
          }
          lastNode = parentCaptures ? null : renNode;
          lastArea = area;
          // Pre-opaque passes can draw with the opaque pass and change the other
          // passes, so it is set up both before and after them. Each draw
          // continues from the one before it, or clears it if this renderer
          // starts empty.
          if (preOpaquePasses.length > 0) {
            prepareOpaquePass(ren, clearsColor, true);
            preOpaquePasses.forEach((pass) => pass.traverse(renNode, viewNode));
          }
          // The next renderer of a captured image continues in the texture
          const { postOpaquePasses, usesColorAttachment, keepsSamples } =
            prepareOpaquePass(ren, clearsColor, parentCaptures);
          // The next renderer starts empty too, and the canvas joins the two, if
          // the texture cannot carry this one. Samples lack what is blended into
          // the resolved color only. A parent reads the texture instead of the
          // canvas: it gets what the samples hold.
          const samplesLackColor =
            isMultisampled &&
            (!keepsSamples ||
              model.volumes.length > 0 ||
              (model.translucentActorCount > 0 && !usesColorAttachment));
          startsEmpty = !parentCaptures && samplesLackColor;
          // always do opaque pass to get a valid color and zbuffer, even if empty
          model.opaquePass.traverse(renNode, viewNode);
          if (postOpaquePasses.length) {
            const gpuViews = {
              colorTextureView: model.opaquePass.getColorTextureView(),
              colorAttachmentTextureView:
                model.opaquePass.getColorAttachmentTextureView(),
              depthTextureView: model.opaquePass.getDepthTextureView(),
            };
            postOpaquePasses.forEach((renderPass) =>
              renderPass.traverse(renNode, viewNode, gpuViews)
            );
          }

          // optional translucent pass
          if (model.translucentActorCount > 0) {
            if (!model.translucentPass) {
              model.defaultTranslucentPass =
                vtkWebGPUOrderIndepenentTranslucentPass.newInstance();
              model.translucentPass = model.defaultTranslucentPass;
            }
            model.translucentPass.setColorTextureView(
              model.opaquePass.getColorTextureView()
            );
            model.translucentPass.setDepthTextureView(
              model.opaquePass.getDepthTextureView()
            );
            if (usesColorAttachment) {
              model.translucentPass.setColorAttachmentTextureView(
                model.opaquePass.getColorAttachmentTextureView()
              );
            }
            model.translucentPass.traverse(renNode, viewNode);
          }

          // optional volume pass
          if (model.volumes.length > 0) {
            if (!model.volumePass) {
              model.volumePass = vtkWebGPUVolumePass.newInstance();
            }
            model.volumePass.setColorTextureView(
              model.opaquePass.getColorTextureView()
            );
            model.volumePass.setDepthTextureView(
              model.opaquePass.getDepthTextureView()
            );
            model.volumePass.setVolumes(model.volumes);
            model.volumePass.traverse(renNode, viewNode);
          }
        }
      }
    }
    // blit the result into the swap chain, unless a parent pass reads our color
    // texture and writes the final image itself
    if (lastNode) {
      publicAPI.finalPass(viewNode, lastNode);
    }
  };

  // Every pass the traversal runs renders the reduced image, through the
  // render scale of the view node: reduced image pixels per canvas pixel.
  // The reduction applies only when this pass writes the final image: a
  // parent that reads the color texture itself expects it at full size.
  const traverseLayers = publicAPI.traverse;
  publicAPI.traverse = (viewNode, parent = null) => {
    const captured = !!parent?.getCaptureDelegateOutput?.();
    const canvas = viewNode.getCanvas();
    const reducedSize = reducedImageSizeOf(
      canvas,
      captured ? 1 : model.imageReductionFactor
    );
    const scale = [
      canvas.width > 0 ? reducedSize[0] / canvas.width : 1,
      canvas.height > 0 ? reducedSize[1] / canvas.height : 1,
    ];
    viewNode.setActiveRenderScale?.(scale);
    try {
      traverseLayers(viewNode, parent);
      model.fullImageSize = [canvas.width, canvas.height];
      model.reducedImageSize = reducedSize;
    } finally {
      viewNode.setActiveRenderScale?.([1, 1]);
    }
  };

  publicAPI.setImageReductionFactor = (factor) => {
    if (!Number.isFinite(factor)) {
      vtkErrorMacro(
        `An image reduction factor must be a finite number, not ${factor}.`
      );
      return false;
    }
    const clamped = Math.min(MAX_IMAGE_REDUCTION_FACTOR, Math.max(1, factor));
    if (clamped === model.imageReductionFactor) {
      return false;
    }
    model.imageReductionFactor = clamped;
    publicAPI.modified();
    return true;
  };

  publicAPI.finalPass = (viewNode, renNode) => {
    if (!model._finalBlitEncoder) {
      publicAPI.createFinalBlitEncoder(viewNode);
    }
    // The opaque pass replaces its color texture when the sample count
    // changes.
    const colorView = model.opaquePass.getColorTextureView();
    if (model._fullScreenQuad.getTextureViews()[0] !== colorView) {
      model._fullScreenQuad.setTextureViews([colorView]);
    }
    model._finalBlitOutputTextureView.createFromTextureHandle(
      viewNode.getCurrentTexture(),
      { depth: 1, format: viewNode.getPresentationFormat() }
    );

    model._finalBlitEncoder.attachTextureViews();
    // The blit writes the canvas, so it covers the unscaled viewport.
    const tsize = renNode.getYInvertedTiledSizeAndOrigin();
    // The first blit of a frame replaces the whole canvas, outside every
    // viewport too. Some GPUs take long to clear a canvas, so a blit that
    // covers it all overwrites it instead. Later blits draw over it.
    const loadOp = viewNode.beginPresentationWrite();
    const canvas = viewNode.getCanvas();
    const overwrites =
      loadOp === 'clear' &&
      tsize.usize === canvas.width &&
      tsize.vsize === canvas.height;
    model._finalBlitEncoder.getDescription().colorAttachments[0].loadOp =
      overwrites ? 'load' : loadOp;
    if (model._finalBlitEncoder.setPipelineHash(overwrites ? 'fpfo' : 'fpf')) {
      model._finalBlitEncoder.setPipelineSettings(
        finalBlitSettings(viewNode.getPresentationFormat(), overwrites)
      );
    }
    model._finalBlitEncoder.begin(viewNode.getCommandEncoder());
    const handle = model._finalBlitEncoder.getHandle();
    handle.setViewport(
      tsize.lowerLeftU,
      tsize.lowerLeftV,
      tsize.usize,
      tsize.vsize,
      0.0,
      1.0
    );
    handle.setScissorRect(
      tsize.lowerLeftU,
      tsize.lowerLeftV,
      tsize.usize,
      tsize.vsize
    );
    // Only a reduced image needs the uniforms of the renderer.
    const [scaleX, scaleY] = renNode.getRenderScale();
    const reduced = scaleX !== 1 || scaleY !== 1;
    model._fullScreenQuad.setPipelineHash(reduced ? 'fpfsqm' : 'fpfsq');
    model._fullScreenQuad.setFragmentShaderTemplate(
      reduced ? magnifyFragTemplate : finalBlitFragTemplate
    );
    model._fullScreenQuad.setWebGPURenderer(reduced ? renNode : null);
    model._fullScreenQuad.prepareAndDraw(model._finalBlitEncoder);
    model._finalBlitEncoder.end();
  };

  publicAPI.createFinalBlitEncoder = (viewNode) => {
    model._finalBlitEncoder = vtkWebGPURenderEncoder.newInstance({
      label: 'forwardPassBlit',
    });
    model._finalBlitEncoder.setDescription({
      colorAttachments: [
        {
          view: null,
          clearValue: [0, 0, 0, 0],
          loadOp: 'load',
          storeOp: 'store',
        },
      ],
    });
    model._fsqSampler = vtkWebGPUSampler.newInstance({
      label: 'finalPassSampler',
    });
    model._fsqSampler.create(viewNode.getDevice(), {
      minFilter: 'linear',
      magFilter: 'linear',
    });
    model._fullScreenQuad = vtkWebGPUFullScreenQuad.newInstance();
    model._fullScreenQuad.setDevice(viewNode.getDevice());
    model._fullScreenQuad.setTextureViews([
      model.opaquePass.getColorTextureView(),
    ]);
    model._fullScreenQuad.setAdditionalBindables([model._fsqSampler]);
    model._fullScreenQuad
      .getShaderReplacements()
      .set('replaceShaderTCoord', (hash, pipeline) => {
        const vDesc = pipeline.getShaderDescription('vertex');
        if (!vDesc.hasOutput('tcoordVS')) {
          vDesc.addOutput('vec2<f32>', 'tcoordVS');
        }
        const fDesc = pipeline.getShaderDescription('fragment');
        fDesc.addBuiltinInput('vec4<f32>', '@builtin(position) fragPos');
      });
    model._finalBlitOutputTextureView = vtkWebGPUTextureView.newInstance();
    model._finalBlitEncoder.setColorTextureView(
      0,
      model._finalBlitOutputTextureView
    );
  };

  publicAPI.incrementOpaqueActorCount = () => model.opaqueActorCount++;
  publicAPI.incrementTranslucentActorCount = () =>
    model.translucentActorCount++;
  publicAPI.addVolume = (volume) => {
    model.volumes.push(volume);
  };

  // Renderer keys survive view and device replacement.
  model._preOpaquePasses = new Map();
  model._postOpaquePasses = new Map();

  const registeredPasses = (registry, renderer) => registry.get(renderer) ?? [];

  const setRendererPasses = (registry, renderer, passes) => {
    const current = registeredPasses(registry, renderer);
    if (
      current.length === passes.length &&
      current.every((pass, index) => pass === passes[index])
    ) {
      return false;
    }
    if (passes.length) {
      registry.set(renderer, [...passes]);
    } else {
      registry.delete(renderer);
    }
    publicAPI.modified();
    return true;
  };

  publicAPI.getPreOpaquePasses = (sceneRenderer) =>
    registeredPasses(model._preOpaquePasses, sceneRenderer);

  publicAPI.setPreOpaquePasses = (sceneRenderer, renderPasses = []) =>
    setRendererPasses(model._preOpaquePasses, sceneRenderer, renderPasses);

  publicAPI.getPostOpaquePasses = (sceneRenderer) =>
    registeredPasses(model._postOpaquePasses, sceneRenderer);

  publicAPI.setPostOpaquePasses = (sceneRenderer, renderPasses = []) =>
    setRendererPasses(model._postOpaquePasses, sceneRenderer, renderPasses);

  publicAPI.releaseGraphicsResources = () => {
    // Release a shared pass once, regardless of where it runs.
    const sharedPasses = new Set();
    for (const lists of [model._preOpaquePasses, model._postOpaquePasses]) {
      lists?.forEach((passes) =>
        passes.forEach((pass) => sharedPasses.add(pass))
      );
    }
    sharedPasses.forEach((pass) => {
      if (!pass.isDeleted?.()) pass.releaseGraphicsResources?.();
    });
    model.opaquePass?.releaseGraphicsResources?.();
    model.translucentPass?.releaseGraphicsResources?.();
    model.volumePass?.releaseGraphicsResources?.();

    model.opaquePass = null;
    // Keep caller-supplied compositing on device replacement.
    if (model.translucentPass === model.defaultTranslucentPass) {
      model.translucentPass = null;
    }
    model.defaultTranslucentPass = null;
    model.volumePass = null;
    model._finalBlitEncoder = null;
    model._finalBlitOutputTextureView = null;
    model._fullScreenQuad = null;
    model._fsqSampler = null;
  };
}

// ----------------------------------------------------------------------------
// Object factory
// ----------------------------------------------------------------------------

const DEFAULT_VALUES = {
  opaqueActorCount: 0,
  translucentActorCount: 0,
  volumes: null,
  opaqueRenderEncoder: null,
  translucentPass: null,
  volumePass: null,
  imageReductionFactor: 1,
  fullImageSize: [0, 0],
  reducedImageSize: [0, 0],
};

// ----------------------------------------------------------------------------

export function extend(publicAPI, model, initialValues = {}) {
  Object.assign(model, DEFAULT_VALUES, initialValues);

  // Build VTK API
  vtkRenderPass.extend(publicAPI, model, initialValues);

  macro.setGet(publicAPI, model, [
    'opaquePass',
    'translucentPass',
    'volumePass',
  ]);
  macro.get(publicAPI, model, [
    'imageReductionFactor',
    'fullImageSize',
    'reducedImageSize',
  ]);

  // Object methods
  vtkForwardPass(publicAPI, model);

  const { imageReductionFactor } = model;
  model.imageReductionFactor = 1;
  publicAPI.setImageReductionFactor(imageReductionFactor);
}

// ----------------------------------------------------------------------------

export const newInstance = macro.newInstance(extend, 'vtkForwardPass');

// ----------------------------------------------------------------------------

export default { newInstance, extend };
