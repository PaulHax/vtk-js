import * as macro from 'vtk.js/Sources/macros';
import vtkWebGPUShaderCache from 'vtk.js/Sources/Rendering/WebGPU/ShaderCache';
import {
  isVerifyingChanges,
  throwMissedChange,
} from 'vtk.js/Sources/Rendering/WebGPU/Helpers/ChangeWatcher';

const { vtkErrorMacro } = macro;

// The average number of draws in the chunks of draws that each have a
// render bundle.
const BUNDLE_CHUNK_SIZE = 32;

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

  // The optional arguments are passed on only when given, as WebGPU picks
  // the overload from the number of arguments.
  publicAPI.setBindGroup = (index, bindGroup, offsets, start, length) => {
    if (offsets === undefined) {
      if (model.boundBindGroups[index] === bindGroup) {
        return;
      }
      model.handle.setBindGroup(index, bindGroup);
      model.boundBindGroups[index] = bindGroup;
      return;
    }
    if (start === undefined) {
      model.handle.setBindGroup(index, bindGroup, offsets);
    } else {
      model.handle.setBindGroup(index, bindGroup, offsets, start, length);
    }
    model.boundBindGroups[index] = null;
  };

  publicAPI.setVertexBuffer = (slot, buffer, offset, size) => {
    if (offset === undefined) {
      if (model.boundVertexBuffers[slot] === buffer) {
        return;
      }
      model.handle.setVertexBuffer(slot, buffer);
      model.boundVertexBuffers[slot] = buffer;
      return;
    }
    if (size === undefined) {
      model.handle.setVertexBuffer(slot, buffer, offset);
    } else {
      model.handle.setVertexBuffer(slot, buffer, offset, size);
    }
    model.boundVertexBuffers[slot] = null;
  };

  publicAPI.setIndexBuffer = (buffer, format, offset, size) => {
    if (offset === undefined) {
      if (
        model.boundIndexBuffer === buffer &&
        model.boundIndexFormat === format
      ) {
        return;
      }
      model.handle.setIndexBuffer(buffer, format);
      model.boundIndexBuffer = buffer;
    } else {
      if (size === undefined) {
        model.handle.setIndexBuffer(buffer, format, offset);
      } else {
        model.handle.setIndexBuffer(buffer, format, offset, size);
      }
      model.boundIndexBuffer = null;
    }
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
    model.lateDrawCallbacks = [];
    model.handle = encoder.beginRenderPass(model.description);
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

  function sameKeys(a, b) {
    if (!a || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        return false;
      }
    }
    return true;
  }

  // Replays pipeline and callback pairs onto the given handle instead of
  // the pass.
  function replayOnto(handle, draws) {
    const passHandle = model.handle;
    model.handle = handle;
    resetBoundState();
    model.boundPipeline = null;
    for (let i = 0; i < draws.length; i += 2) {
      publicAPI.setPipeline(draws[i]);
      draws[i + 1](publicAPI);
    }
    model.handle = passHandle;
    resetBoundState();
    model.boundPipeline = null;
  }

  // A handle that lists the commands given to it before passing them on.
  function newCommandList(commands, target) {
    const handle = {};
    [
      'setPipeline',
      'setBindGroup',
      'setVertexBuffer',
      'setIndexBuffer',
      'draw',
      'drawIndexed',
    ].forEach((name) => {
      handle[name] = (...args) => {
        commands.push(name, ...args);
        target?.[name](...args);
      };
    });
    return handle;
  }

  function recordChunk(keys, draws) {
    const pipeline = draws[0];
    const pd = pipeline.getPipelineDescription();
    const bundleEncoder = pipeline
      .getDevice()
      .getHandle()
      .createRenderBundleEncoder({
        colorFormats: pd.fragment.targets.map((target) => target.format),
        depthStencilFormat: pd.depthStencil?.format,
        sampleCount: pd.multisample?.count ?? 1,
      });
    const commands = isVerifyingChanges() ? [] : null;
    replayOnto(
      commands ? newCommandList(commands, bundleEncoder) : bundleEncoder,
      draws
    );
    return { keys, commands, handle: bundleEncoder.finish() };
  }

  // Whether a chunk of draws ends after the draw with this key. Chunks end
  // after about one in BUNDLE_CHUNK_SIZE keys, chosen when a key is first
  // seen, so that adding or removing draws changes only the chunks that
  // hold them.
  function endsChunk(key) {
    let ends = model.chunkEnds.get(key);
    if (ends === undefined) {
      model.keyCount++;
      ends = model.keyCount % BUNDLE_CHUNK_SIZE === 0;
      model.chunkEnds.set(key, ends);
    }
    return ends;
  }

  // Draws the opaque draws from render bundles, one per chunk of draws
  // that have draw keys, and the others directly in their place. A chunk
  // whose pipelines and keys are those of a chunk of the last pass reuses
  // its bundle, as equal keys stand for equal commands.
  function drawFromBundles(bundles) {
    if (bundles.chunksBase !== bundles.base) {
      bundles.chunks = new Map();
      bundles.chunksBase = bundles.base;
    }
    const previous = bundles.chunks;
    const current = new Map();
    const pending = [];
    let keys = [];
    let draws = [];

    const executePending = () => {
      if (pending.length) {
        model.handle.executeBundles(pending);
        pending.length = 0;
        resetBoundState();
        model.boundPipeline = null;
      }
    };
    const endChunk = () => {
      if (!draws.length) {
        return;
      }
      let chunk = previous.get(keys[1]);
      if (
        !sameKeys(chunk?.keys, keys) ||
        (isVerifyingChanges() && !chunk.commands)
      ) {
        chunk = recordChunk(keys, draws);
      } else if (isVerifyingChanges()) {
        const commands = [];
        replayOnto(newCommandList(commands, null), draws);
        if (!sameKeys(commands, chunk.commands)) {
          throwMissedChange('A draw of a render bundle');
        }
      }
      current.set(keys[1], chunk);
      pending.push(chunk.handle);
      keys = [];
      draws = [];
    };

    const groups = model.drawCallbacks;
    for (let g = 0; g < groups.length; g++) {
      const { pipeline, callbacks, drawKeys } = groups[g];
      for (let c = 0; c < callbacks.length; c++) {
        const key = drawKeys[c]?.(pipeline);
        if (key) {
          keys.push(pipeline, key);
          draws.push(pipeline, callbacks[c]);
          if (endsChunk(key)) {
            endChunk();
          }
        } else {
          endChunk();
          executePending();
          publicAPI.setPipeline(pipeline);
          callbacks[c](publicAPI);
        }
      }
    }
    endChunk();
    executePending();
    bundles.chunks = current;
  }

  publicAPI.end = () => {
    model.replayBindGroups = new Map();
    const bundles = model.drawBundles;
    model.drawBundles = null;
    if (bundles) {
      drawFromBundles(bundles);
    } else {
      replay(model.drawCallbacks);
    }
    replay(model.lateDrawCallbacks);
    model.replayBindGroups = null;
    if (model.label) {
      model.handle.popDebugGroup();
    }
    model.handle.end();
    model.boundPipeline = null;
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

  // Lets the next end() draw the draws registered with a draw key from
  // render bundles kept in the given object, which also holds the base
  // that every bundle depends on.
  publicAPI.setDrawBundles = (bundles) => {
    model.drawBundles = bundles;
  };

  // register pipeline callbacks from a mapper. The optional draw key
  // function, given the pipeline, returns a value that stays the same only
  // while the callback issues the same commands, or null.
  publicAPI.registerDrawCallback = (
    pipeline,
    cb,
    afterOpaque = false,
    drawKey = null
  ) => {
    // Emissive draws test opaque depth without writing depth themselves.
    const group = afterOpaque ? model.lateDrawCallbacks : model.drawCallbacks;
    // Source-over blending must preserve callback order across pipelines.
    const start = model.preserveDrawOrder ? Math.max(0, group.length - 1) : 0;
    for (let i = start; i < group.length; i++) {
      if (group[i].pipeline === pipeline) {
        group[i].callbacks.push(cb);
        group[i].drawKeys.push(drawKey);
        return;
      }
    }

    group.push({ pipeline, callbacks: [cb], drawKeys: [drawKey] });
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
  // the render bundles for the next end(), and the draw keys after which
  // a chunk of them ends
  model.drawBundles = null;
  model.chunkEnds = new WeakMap();
  model.keyCount = 0;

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
