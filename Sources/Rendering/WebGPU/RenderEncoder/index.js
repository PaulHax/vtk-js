import * as macro from 'vtk.js/Sources/macros';
import vtkWebGPUShaderCache from 'vtk.js/Sources/Rendering/WebGPU/ShaderCache';
import { getTimestampWrites as getFrameTimestampWrites } from 'vtk.js/Sources/Rendering/WebGPU/FrameTimer';
import { getTimestampWrites } from 'vtk.js/Sources/Rendering/WebGPU/RenderTimerLog';

const { vtkErrorMacro } = macro;

// ----------------------------------------------------------------------------
// vtkWebGPURenderEncoder methods
// ----------------------------------------------------------------------------
function vtkWebGPURenderEncoder(publicAPI, model) {
  // Set our className
  model.classHierarchy.push('vtkWebGPURenderEncoder');

  // The bind groups and buffers set on the pass. WebGPU keeps them across
  // draws and pipeline changes, so setting the same one again is skipped.
  function resetBoundState() {
    model.boundBindGroups.length = 0;
    model.boundVertexBuffers.length = 0;
    model.boundIndexBuffer = null;
    model.boundIndexFormat = null;
  }

  // Code that uses the pass handle directly can change any of that state.
  publicAPI.getHandle = () => {
    resetBoundState();
    return model.handle;
  };

  // WebGPU picks the overload from the number of arguments, so the dynamic
  // offsets are passed on only when given.
  publicAPI.setBindGroup = (index, bindGroup, ...offsets) => {
    const plain = !offsets.length;
    if (plain && model.boundBindGroups[index] === bindGroup) {
      return;
    }
    model.handle.setBindGroup(index, bindGroup, ...offsets);
    model.boundBindGroups[index] = plain ? bindGroup : undefined;
  };

  publicAPI.setVertexBuffer = (slot, buffer, offset, size) => {
    const whole = offset === undefined && size === undefined;
    if (whole && model.boundVertexBuffers[slot] === buffer) {
      return;
    }
    model.handle.setVertexBuffer(slot, buffer, offset, size);
    model.boundVertexBuffers[slot] = whole ? buffer : undefined;
  };

  publicAPI.setIndexBuffer = (buffer, format, offset, size) => {
    const whole = offset === undefined && size === undefined;
    if (
      whole &&
      model.boundIndexBuffer === buffer &&
      model.boundIndexFormat === format
    ) {
      return;
    }
    model.handle.setIndexBuffer(buffer, format, offset, size);
    model.boundIndexBuffer = whole ? buffer : null;
    model.boundIndexFormat = format;
  };

  publicAPI.draw = (vertexCount, instanceCount, firstVertex, firstInstance) => {
    model.handle.draw(vertexCount, instanceCount, firstVertex, firstInstance);
  };

  publicAPI.drawIndexed = (
    indexCount,
    instanceCount,
    firstIndex,
    baseVertex,
    firstInstance
  ) => {
    model.handle.drawIndexed(
      indexCount,
      instanceCount,
      firstIndex,
      baseVertex,
      firstInstance
    );
  };

  publicAPI.begin = (encoder) => {
    model.drawCallbacks = [];
    model._lateDrawCallbacks = [];
    // A pass can write timestamps for one timer only.
    const timestampWrites =
      getTimestampWrites(encoder, model.label) ??
      getFrameTimestampWrites(encoder, model.label);
    model.handle = encoder.beginRenderPass(
      timestampWrites
        ? { ...model.description, timestampWrites }
        : model.description
    );
    resetBoundState();
    if (model.label) {
      model.handle.pushDebugGroup(model.label);
    }
  };

  // The draw callbacks only bind and draw, so while they run the bind groups
  // they share (such as the renderer's) do not change and are looked up once.
  function replay(group) {
    for (let g = 0; g < group.length; g++) {
      const { pipeline, callbacks } = group[g];
      publicAPI.setPipeline(pipeline);
      for (let c = 0; c < callbacks.length; c++) {
        callbacks[c](publicAPI);
      }
    }
  }

  publicAPI.end = () => {
    model.replayBindGroups = new Map();
    replay(model.drawCallbacks);
    replay(model._lateDrawCallbacks);
    model._lateDrawCallbacks = [];
    model.replayBindGroups = null;
    if (model.label) {
      model.handle.popDebugGroup();
    }
    model.handle.end();
    model.boundPipeline = null;
    // setHandle() can give the next pass, without begin()
    resetBoundState();
  };

  publicAPI.setPipeline = (pl) => {
    if (model.boundPipeline === pl) {
      return;
    }
    model.handle.setPipeline(pl.getHandle());
    const pd = pl.getPipelineDescription();
    const fragmentTargets = pd.fragment?.targets;

    // check attachment state
    if (model.colorTextureViews.length !== fragmentTargets.length) {
      console.log(
        `mismatched attachment counts on pipeline ${fragmentTargets.length} while encoder has ${model.colorTextureViews.length}`
      );
      console.trace();
    } else {
      for (let i = 0; i < model.colorTextureViews.length; i++) {
        const fmt = model.colorTextureViews[i].getTexture()?.getFormat();
        if (fmt && fmt !== fragmentTargets[i].format) {
          console.log(
            `mismatched attachments for attachment ${i} on pipeline ${fragmentTargets[i].format} while encoder has ${fmt}`
          );
          console.trace();
        }
      }
    }

    // check depth buffer
    const hasDepthAttachment = !!model.depthTextureView;
    const pipelineUsesDepth = 'depthStencil' in pd;
    if (hasDepthAttachment !== pipelineUsesDepth) {
      console.log('mismatched depth attachments');
      console.trace();
    } else if (model.depthTextureView) {
      const dfmt = model.depthTextureView.getTexture()?.getFormat();
      if (dfmt && dfmt !== pd.depthStencil.format) {
        console.log(
          `mismatched depth attachments on pipeline ${pd.depthStencil.format} while encoder has ${dfmt}`
        );
        console.trace();
      }
    }
    model.boundPipeline = pl;
  };

  publicAPI.replaceShaderCode = (pipeline) => {
    model.replaceShaderCodeFunction(pipeline);
  };

  publicAPI.setColorTextureView = (idx, view) => {
    if (model.colorTextureViews[idx] === view) {
      return;
    }
    model.colorTextureViews[idx] = view;
  };

  publicAPI.setResolveTextureView = (idx, view) => {
    if (model.resolveTextureViews[idx] === view) {
      return;
    }
    model.resolveTextureViews[idx] = view;
  };

  publicAPI.activateBindGroup = (bg) => {
    const device = model.boundPipeline.getDevice();
    const midx = model.boundPipeline.getBindGroupLayoutIndex(bg.getLabel());
    if (midx < 0) {
      vtkErrorMacro(
        `vtkWebGPURenderEncoder: could not find bind group layout ${bg.getLabel()}`
      );
      return;
    }
    // A layout mismatch is a WebGPU validation error at draw time, which the
    // device reports, so the draw path does not compare layouts itself.
    const replayed = model.replayBindGroups;
    let handle = replayed?.get(bg);
    if (!handle) {
      handle = bg.getBindGroup(device);
      replayed?.set(bg, handle);
    }
    publicAPI.setBindGroup(midx, handle);
  };

  publicAPI.attachTextureViews = () => {
    // for each texture create a view if we do not already have one
    for (let i = 0; i < model.colorTextureViews.length; i++) {
      if (!model.description.colorAttachments[i]) {
        model.description.colorAttachments[i] = {
          view: model.colorTextureViews[i].getHandle(),
        };
      } else {
        model.description.colorAttachments[i].view =
          model.colorTextureViews[i].getHandle();
      }
      // MSAA: set resolveTarget if a resolve texture view is provided
      if (model.resolveTextureViews[i]) {
        model.description.colorAttachments[i].resolveTarget =
          model.resolveTextureViews[i].getHandle();
        // When using MSAA, the multisampled texture is transient;
        // store only into the resolve target
        model.description.colorAttachments[i].storeOp = 'discard';
      }
    }
    if (model.depthTextureView) {
      model.description.depthStencilAttachment.view =
        model.depthTextureView.getHandle();
    }
  };

  // register pipeline callbacks from a mapper
  publicAPI.registerDrawCallback = (pipeline, cb, afterOpaque = false) => {
    // A pipeline still compiling in the background has no handle yet; its
    // draw is left out of this frame.
    if (!pipeline.getHandle()) {
      return;
    }
    // Emissive draws test opaque depth without writing depth themselves.
    const group = afterOpaque ? model._lateDrawCallbacks : model.drawCallbacks;
    // Source-over blending must preserve callback order across pipelines.
    const start = model.preserveDrawOrder ? Math.max(0, group.length - 1) : 0;
    for (let i = start; i < group.length; i++) {
      if (group[i].pipeline === pipeline) {
        group[i].callbacks.push(cb);
        return;
      }
    }

    group.push({ pipeline, callbacks: [cb] });
  };
}

// ----------------------------------------------------------------------------
// Object factory
// ----------------------------------------------------------------------------
const DEFAULT_VALUES = {
  description: null,
  handle: null,
  boundPipeline: null,
  pipelineHash: null,
  pipelineSettings: null,
  replaceShaderCodeFunction: null,
  preserveDrawOrder: false,
  depthTextureView: null,
  label: null,
};

// ----------------------------------------------------------------------------
export function extend(publicAPI, model, initialValues = {}) {
  Object.assign(model, DEFAULT_VALUES, initialValues);

  // Build VTK API
  macro.obj(publicAPI, model);

  // Not enumerable, because the state cannot contain live pipelines.
  Object.defineProperty(model, 'drawCallbacks', {
    enumerable: false,
    writable: true,
  });
  model._lateDrawCallbacks = [];

  model.description = {
    colorAttachments: [
      {
        view: undefined,
        loadOp: 'load',
        storeOp: 'store',
      },
    ],
    depthStencilAttachment: {
      view: undefined,
      depthLoadOp: 'clear',
      depthClearValue: 0.0,
      depthStoreOp: 'store',
    },
  };

  // default shader code just writes out the computedColor
  model.replaceShaderCodeFunction = (pipeline) => {
    const fDesc = pipeline.getShaderDescription('fragment');
    fDesc.addOutput('vec4<f32>', 'outColor');
    let code = fDesc.getCode();
    code = vtkWebGPUShaderCache.substitute(code, '//VTK::RenderEncoder::Impl', [
      'output.outColor = computedColor;',
    ]).result;
    fDesc.setCode(code);
  };

  // default pipeline settings
  model.pipelineSettings = {
    primitive: { cullMode: 'none' },
    depthStencil: {
      depthWriteEnabled: true,
      depthCompare: 'greater-equal',
      format: 'depth32float',
    },
    fragment: {
      targets: [
        {
          format: 'rgba16float',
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
  };

  model.colorTextureViews = [];
  model.resolveTextureViews = [];
  model.boundBindGroups = [];
  model.boundVertexBuffers = [];
  // bind group -> handle while end() replays the draw callbacks
  model.replayBindGroups = null;

  macro.get(publicAPI, model, ['boundPipeline', 'colorTextureViews']);

  macro.setGet(publicAPI, model, [
    'depthTextureView',
    'description',
    'handle',
    'label',
    'pipelineHash',
    'pipelineSettings',
    'replaceShaderCodeFunction',
  ]);

  // For more macro methods, see "Sources/macros.js"
  // Object specific methods
  vtkWebGPURenderEncoder(publicAPI, model);
}

// ----------------------------------------------------------------------------
export const newInstance = macro.newInstance(extend, 'vtkWebGPURenderEncoder');

// ----------------------------------------------------------------------------
export default { newInstance, extend };
