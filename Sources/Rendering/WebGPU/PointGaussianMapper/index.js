import { mat4 } from 'gl-matrix';
import macro from 'vtk.js/Sources/macros';
import {
  objectKey,
  sameKey,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/helpers';
import vtkProp from 'vtk.js/Sources/Rendering/Core/Prop';
import vtkWebGPUBufferManager from 'vtk.js/Sources/Rendering/WebGPU/BufferManager';
import { getWebGPUContext } from 'vtk.js/Sources/Rendering/WebGPU/Helpers/Context';
import { newStorageArray } from 'vtk.js/Sources/Rendering/WebGPU/Helpers/StorageArray';
import vtkWebGPUShaderCache from 'vtk.js/Sources/Rendering/WebGPU/ShaderCache';
import vtkWebGPUSimpleMapper from 'vtk.js/Sources/Rendering/WebGPU/SimpleMapper';
import vtkWebGPUUniformBuffer from 'vtk.js/Sources/Rendering/WebGPU/UniformBuffer';
import { registerOverride } from 'vtk.js/Sources/Rendering/WebGPU/ViewNodeFactory';

import {
  describeAttributes,
  instanceOrder,
  packAttributes,
  TUPLE_LENGTH,
} from './attributes';
import { fragmentShader, vertexShader } from './shaders';

const { BufferUsage } = vtkWebGPUBufferManager;
const { vtkErrorMacro, vtkWarningMacro } = macro;
// A bound array must contain at least one element even when ids are implicit.
const IMPLICIT_ORDER = Uint32Array.of(0);

function setStorageData(device, storage, data) {
  const buffer = storage.getBuffer();
  if (buffer && buffer.getSizeInBytes() >= data.byteLength) {
    device.getHandle().queue.writeBuffer(buffer.getHandle(), 0, data);
    return;
  }
  storage.setBuffer(
    device.getBufferManager().getBuffer({
      usage: BufferUsage.Storage,
      label: storage.getLabel(),
      // The shared buffer helper copies a typed array's entire backing store.
      nativeArray:
        data.byteOffset || data.byteLength !== data.buffer.byteLength
          ? data.slice()
          : data,
    })
  );
  buffer?.getHandle().destroy();
}

function releaseStorage(storage) {
  storage.getBuffer()?.getHandle().destroy();
  storage.setBuffer(null);
}

function vtkWebGPUPointGaussianMapper(publicAPI, model) {
  model.classHierarchy.push('vtkWebGPUPointGaussianMapper');

  const splatData = newStorageArray('splatData', 'SplatTuple');
  const splatOrder = newStorageArray('splatOrder', 'u32');
  const matrix = new Float64Array(16);
  model.additionalBindables.push(splatData, splatOrder);

  let dataKey = null;
  let orderKey = null;
  let placement = null;
  let drawCount = 0;
  let useOrder = false;
  let warnedCustomShader = false;
  let lastError = null;
  let additive = false;

  const releaseResources = publicAPI.releaseGraphicsResources;
  publicAPI.releaseGraphicsResources = () => {
    releaseStorage(splatData);
    releaseStorage(splatOrder);
    dataKey = null;
    orderKey = null;
    placement = null;
    drawCount = 0;
    releaseResources();
  };
  publicAPI.delete = macro.chain(
    publicAPI.releaseGraphicsResources,
    publicAPI.delete
  );

  publicAPI.buildPass = (prepass) => {
    if (!prepass) return;
    const { parent, renderer, device } = getWebGPUContext(
      publicAPI,
      'vtkWebGPUActor'
    );
    if (model.device !== device) {
      publicAPI.releaseGraphicsResources();
    }
    model.WebGPUActor = parent;
    model.WebGPURenderer = renderer;
    model.device = device;
  };

  model.shaderReplacements.set('replaceShaderSplat', (hash, pipeline) => {
    const vertex = pipeline.getShaderDescription('vertex');
    vertex.addBuiltinInput('u32', '@builtin(vertex_index) cornerId');
    vertex.addBuiltinInput('u32', '@builtin(instance_index) instanceId');
    vertex.addBuiltinOutput('vec4<f32>', '@builtin(position) Position');
    vertex.addOutput('vec4<f32>', 'color');
    vertex.addOutput('vec2<f32>', 'offset');
    vertex.setCode(
      vtkWebGPUShaderCache.substitute(
        vertex.getCode(),
        '//VTK::Splat::Dec',
        'struct SplatTuple { position: vec4f, scale: vec4f, rotation: vec4f, color: vec4f };'
      ).result
    );
  });

  // Points or splats uploaded for the current input and order.
  publicAPI.getNumberOfDrawnPoints = () => drawCount;

  publicAPI.computePipelineHash = () => {
    model.pipelineHash = additive
      ? 'point-gaussian-additive'
      : 'point-gaussian';
  };

  publicAPI.getPipelineSettings = () => {
    if (!additive) return null;
    return {
      depthStencil: { depthWriteEnabled: false },
      fragment: {
        targets: [
          {
            ...model.renderEncoder.getPipelineSettings().fragment.targets[0],
            blend: {
              color: { srcFactor: 'src-alpha', dstFactor: 'one' },
              alpha: { srcFactor: 'one', dstFactor: 'one' },
            },
          },
        ],
      },
    };
  };

  function updateData(mapper, poly, attributes) {
    const { count } = attributes;
    const verts = poly.getVerts?.();
    const order = mapper.getScaleFactor() === 0 ? null : mapper.getPointOrder();
    const nextOrderKey = [
      count,
      poly.getReferenceByName('mtime'),
      ...objectKey(verts),
      ...objectKey(order),
    ];
    const limit = Math.min(
      model.device.getHandle().limits.maxBufferSize,
      model.device.getHandle().limits.maxStorageBufferBindingSize
    );
    if (count * TUPLE_LENGTH * Float32Array.BYTES_PER_ELEMENT > limit) {
      throw new Error(
        'Gaussian tuples exceed the WebGPU storage buffer limit.'
      );
    }

    if (!sameKey(nextOrderKey, orderKey)) {
      const indices = instanceOrder(verts, order, count);
      if (indices && indices.byteLength > limit) {
        throw new Error(
          'Gaussian point order exceeds the WebGPU storage buffer limit.'
        );
      }
      setStorageData(
        model.device,
        splatOrder,
        indices?.length ? indices : IMPLICIT_ORDER
      );
      orderKey = nextOrderKey;
      useOrder = indices !== null;
      drawCount = indices?.length ?? count;
    }
    if (drawCount && !sameKey(attributes.key, dataKey)) {
      const { data, ...packedPlacement } = packAttributes(
        mapper,
        poly,
        attributes
      );
      setStorageData(model.device, splatData, data);
      placement = packedPlacement;
      dataKey = attributes.key;
    }
  }

  publicAPI.updateBuffers = () => {
    const mapper = model.renderable;
    const actor = model.WebGPUActor.getRenderable();
    const property = actor.getProperty();
    actor.computeMatrix();
    mat4.transpose(matrix, actor.getMatrix());
    mat4.translate(matrix, matrix, placement.shift);
    if (actor.getCoordinateSystem() === vtkProp.CoordinateSystem.WORLD) {
      const center = model.WebGPURenderer.getStabilizedCenterByReference();
      matrix[12] -= center[0];
      matrix[13] -= center[1];
      matrix[14] -= center[2];
    }

    model.UBO.setArray('MCSC', matrix);
    model.UBO.setArray('Color', [...property.getColor(), 1]);
    model.UBO.setArray('Lowpass', [...mapper.getLowpassMatrixByReference(), 0]);
    model.UBO.setValue('UseColor', Number(placement.hasColors));
    model.UBO.setValue('UseOpacity', Number(placement.hasOpacity));
    model.UBO.setValue('UseOrder', Number(useOrder));
    model.UBO.setValue('Opacity', property.getOpacity());
    model.UBO.setValue('ScaleFactor', mapper.getScaleFactor());
    model.UBO.setValue('BoundScale', mapper.getBoundScale());
    model.UBO.setValue('PointSize', property.getPointSize());
    model.UBO.sendIfNeeded(model.device);
  };

  function render(prepass, opaque) {
    if (!prepass || !model.device || model.WebGPURenderer.getSelector()) return;
    const mapper = model.renderable;
    if (!mapper.getStatic()) mapper.update();
    const poly = mapper.getInputData();
    if (!poly?.getPoints()?.getNumberOfPoints()) {
      if (placement || orderKey) publicAPI.releaseGraphicsResources();
      return;
    }
    if (mapper.getScaleFactor() !== 0 && mapper.getSplatShaderCode()) {
      if (!warnedCustomShader) {
        vtkWarningMacro('WebGPU Gaussian splats do not support custom GLSL.');
        warnedCustomShader = true;
      }
      return;
    }
    try {
      updateData(mapper, poly, describeAttributes(mapper, poly));
      lastError = null;
    } catch (error) {
      if (error.message !== lastError) {
        vtkErrorMacro(error.message);
        lastError = error.message;
      }
      return;
    }
    const count = publicAPI.getNumberOfDrawnPoints();
    if (!count) return;

    additive = opaque && mapper.getEmissive();
    const encoder = model.WebGPURenderer.getRenderEncoder();
    publicAPI.setNumberOfInstances(count);
    publicAPI.prepareToDraw(encoder);
    encoder.registerDrawCallback(model.pipeline, publicAPI.draw, additive);
  }

  publicAPI.opaquePass = (prepass) => render(prepass, true);
  publicAPI.translucentPass = (prepass) => render(prepass, false);
}

export function extend(publicAPI, model, initialValues = {}) {
  vtkWebGPUSimpleMapper.extend(publicAPI, model, {
    vertexShaderTemplate: vertexShader,
    fragmentShaderTemplate: fragmentShader,
    numberOfVertices: 4,
    topology: 'triangle-strip',
    ...initialValues,
  });
  model.UBO = vtkWebGPUUniformBuffer.newInstance({ label: 'splatUBO' });
  model.UBO.addEntry('MCSC', 'mat4x4<f32>');
  model.UBO.addEntry('Color', 'vec4<f32>');
  model.UBO.addEntry('Lowpass', 'vec4<f32>');
  model.UBO.addEntry('UseColor', 'u32');
  model.UBO.addEntry('UseOpacity', 'u32');
  model.UBO.addEntry('UseOrder', 'u32');
  model.UBO.addEntry('Opacity', 'f32');
  model.UBO.addEntry('ScaleFactor', 'f32');
  model.UBO.addEntry('BoundScale', 'f32');
  model.UBO.addEntry('PointSize', 'f32');
  vtkWebGPUPointGaussianMapper(publicAPI, model);
}

export const newInstance = macro.newInstance(
  extend,
  'vtkWebGPUPointGaussianMapper'
);
export default { newInstance, extend };
registerOverride('vtkPointGaussianMapper', newInstance);
