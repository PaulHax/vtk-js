import { mat4, vec3 } from 'gl-matrix';
import macro from 'vtk.js/Sources/macros';
import {
  determinant3x3,
  invert3x3,
  multiply3x3_mat3,
} from 'vtk.js/Sources/Common/Core/Math';
import {
  objectKey,
  sameKey,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/helpers';
import vtkProp from 'vtk.js/Sources/Rendering/Core/Prop';
import { getWebGPUContext } from 'vtk.js/Sources/Rendering/WebGPU/Helpers/Context';
import {
  newStorageArray,
  releaseStorageArray as releaseStorage,
  setStorageArrayData as setStorageData,
} from 'vtk.js/Sources/Rendering/WebGPU/Helpers/StorageArray';
import vtkWebGPUShaderCache from 'vtk.js/Sources/Rendering/WebGPU/ShaderCache';
import vtkWebGPUSimpleMapper from 'vtk.js/Sources/Rendering/WebGPU/SimpleMapper';
import vtkWebGPUUniformBuffer from 'vtk.js/Sources/Rendering/WebGPU/UniformBuffer';
import { registerOverride } from 'vtk.js/Sources/Rendering/WebGPU/ViewNodeFactory';

import {
  describeAttributes,
  instanceOrder,
  packAttributes,
  packCompactSprites,
  COMPACT_SPRITE_TUPLE_LENGTH,
  TUPLE_LENGTH,
} from './attributes';
import { createDepthSorter } from './depthSorter';
import {
  fragmentShader,
  harmonicsDeclarations,
  harmonicsEvaluation,
  vertexShader,
} from './shaders';

const { vtkErrorMacro, vtkWarningMacro } = macro;
// A bound array must contain at least one element even when ids are implicit.
const IMPLICIT_ORDER = Uint32Array.of(0);
const NO_PAGE_OFFSETS = new Float32Array(4);
// The node and the frame that used a caller's sorter last.
const sorterUses = new WeakMap();

// Draw ranges as [firstSlot, count] pairs from flat [page, firstTuple, count]
// triples, which must stay inside allocated pages. Ranges that continue one
// another are drawn together.
function resolveRanges(storage, ranges) {
  if (!(ranges instanceof Uint32Array) || ranges.length % 3) {
    throw new Error(
      'Prepared page ranges require Uint32 [page, first, count].'
    );
  }
  const pageTuples = storage.getPageTupleCount();
  const allocated = storage.getAllocationByReference();
  const resolved = [];
  let total = 0;
  for (let i = 0; i < ranges.length; i += 3) {
    const page = ranges[i];
    const first = ranges[i + 1];
    const count = ranges[i + 2];
    if (!allocated[page] || first + count > pageTuples) {
      throw new Error('Prepared page ranges must stay inside allocated pages.');
    }
    const slot = page * pageTuples + first;
    const previous = resolved.at(-1);
    if (previous && previous[0] + previous[1] === slot) {
      previous[1] += count;
    } else if (count) {
      resolved.push([slot, count]);
    }
    total += count;
  }
  return { resolved, total };
}

// One opacity per page from one per [page, firstTuple, count] range. The
// shader looks the value up by page, so ranges that share a page share it.
function pageOpacitiesFromRanges(storage, ranges, rangeOpacities) {
  if (
    !(ranges instanceof Uint32Array) ||
    !(rangeOpacities instanceof Float32Array) ||
    rangeOpacities.length !== ranges.length / 3
  ) {
    throw new Error(
      'Range opacities require ranges and one Float32 value per range.'
    );
  }
  const opacities = new Float32Array(storage.getPageCount()).fill(1);
  const assigned = new Uint8Array(opacities.length);
  for (let range = 0; range < rangeOpacities.length; range++) {
    const page = ranges[range * 3];
    const opacity = rangeOpacities[range];
    if (!(opacity >= 0 && opacity <= 1)) {
      throw new Error('Range opacities must be between 0 and 1.');
    }
    if (page >= opacities.length) {
      throw new Error('Prepared page ranges must stay inside allocated pages.');
    }
    if (assigned[page] && opacities[page] !== opacity) {
      throw new Error('Ranges that share a page need the same opacity.');
    }
    opacities[page] = opacity;
    assigned[page] = 1;
  }
  return opacities;
}

// Whether every [firstSlot, count] interval of slots lies inside the union of
// the intervals of within.
function slotsWithin(slots, within) {
  const merged = [];
  [...within]
    .sort((left, right) => left[0] - right[0])
    .forEach(([slot, count]) => {
      const last = merged.at(-1);
      if (last && slot <= last[1]) last[1] = Math.max(last[1], slot + count);
      else merged.push([slot, slot + count]);
    });
  return slots.every(([slot, count]) =>
    merged.some(([start, end]) => slot >= start && slot + count <= end)
  );
}

// The pages that hold the slots of an order.
function pagesOfOrder(device, storage, order) {
  const slots = order.getData();
  if (!(slots instanceof Uint32Array) || order.getNumberOfComponents() !== 1) {
    throw new Error('Prepared page order requires one-component Uint32 slots.');
  }
  const { limits } = device.getHandle();
  if (
    slots.byteLength >
    Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize)
  ) {
    throw new Error(
      'Gaussian point order exceeds the WebGPU storage buffer limit.'
    );
  }
  const pageTuples = storage.getPageTupleCount();
  const seen = new Uint8Array(storage.getPageCount());
  const pages = [];
  for (let i = 0; i < slots.length; i++) {
    const page = Math.floor(slots[i] / pageTuples);
    if (!seen[page]) {
      seen[page] = 1;
      pages.push(page);
    }
  }
  return pages;
}

function requireDistanceRange(range) {
  if (
    range.length !== 2 ||
    !Number.isFinite(range[0]) ||
    !Number.isFinite(range[1]) ||
    range[0] <= 0 ||
    range[1] <= range[0]
  ) {
    throw new Error(
      'Gaussian sort distanceRange requires two increasing positive distances.'
    );
  }
  return range;
}

// The eye distances that quantized sort keys cover: from half the near
// clipping distance to twice the farthest point of the far plane. A range
// that still covers the view, and is not more than 16 times wider than
// needed, is kept so that clipping range changes alone do not re-sort.
function quantizationRange(camera, previous) {
  const [near, far] = camera.getClippingRangeByReference();
  let reach;
  if (camera.getParallelProjection()) {
    reach = Math.hypot(far, 3 * camera.getParallelScale());
  } else {
    const slope = Math.tan((camera.getViewAngle() * Math.PI) / 360);
    // Allow for aspect ratios up to two.
    reach = far * Math.sqrt(1 + 5 * slope * slope);
  }
  const lowest = Math.max(near, far * 1e-7, Number.MIN_VALUE);
  if (
    previous &&
    lowest >= previous[0] &&
    reach <= previous[1] &&
    previous[1] / previous[0] <= (16 * reach) / lowest
  ) {
    return previous;
  }
  return [lowest / 2, reach * 2];
}

function vtkWebGPUPointGaussianMapper(publicAPI, model) {
  model.classHierarchy.push('vtkWebGPUPointGaussianMapper');

  const splatData = newStorageArray('splatData', 'SplatTuple');
  const splatOrder = newStorageArray('splatOrder', 'u32');
  const pageOffsets = newStorageArray('pageOffsets', 'vec4f');
  const matrix = new Float64Array(16);
  model.additionalBindables.push(splatData, splatOrder, pageOffsets);
  // Keep the base layout stable by placing coefficient bindings last.
  const coefficientBuffer = newStorageArray('splatHarmonics', 'u32');
  const renderHarmonics = newStorageArray('harmonicsFrames', 'vec4f');

  let dataKey = null;
  let orderKey = null;
  let placement = null;
  let drawCount = 0;
  let useOrder = false;
  let warnedCustomShader = false;
  let lastError = null;
  let additive = false;
  let compactSprites = false;
  let compactInput = false;
  // Compact sprites drawn in the opaque pass whose colors are all opaque: no
  // blending and, without round points, no fragment discard.
  let opaqueSprites = false;
  // One point primitive per sprite instead of an instanced quad.
  let pointPrimitive = false;
  let snapToPixel = false;
  // Point pages whose alpha byte is blended (alphaMode 'blend').
  let pageAlpha = false;
  // Prepared pages bind caller-owned tuple storage; the mapper never writes
  // or destroys it.
  let pageStorage = null;
  // The pages that the order draws, and the order they were read from.
  let orderPages = null;
  let checkedOrderKey = null;
  let rangesKey = null;
  let drawRanges = null;
  let offsetsKey = null;
  let offsetValues = null;
  let nextOffsets = null;
  let pageOpacities = null;
  let pageOpacitiesKey = null;
  let shDegree = 0;
  let basisKey = null;
  const lastEye = new Float32Array(4);
  let depthSorter = null;
  // The sorter that wrote the sort result: the mapper's own or the caller's.
  let resultSorter = null;
  let sortResult = null;
  let sortKey = null;
  let compactRanges = null;
  let compactRangesKey = null;
  let sortTranslations = null;
  let gpuOrderBound = false;
  let fallbackReason = null;
  let fallbackConfig = null;
  let sortPrepared = null;
  // The [firstSlot, count] intervals that the current sort result orders.
  let sortedSlots = null;
  // The sorter has not returned an order for the current sort inputs, so
  // the drawn order, if any, is an older one.
  let awaitingSort = false;
  // The gpuSort whose sorter failure was reported. Another gpuSort starts a
  // new sorter.
  let failedSort = null;

  function dropSortResult() {
    if (gpuOrderBound) splatOrder.setBuffer(null);
    gpuOrderBound = false;
    resultSorter = null;
    sortResult = null;
    sortedSlots = null;
    sortKey = null;
    sortPrepared = null;
    awaitingSort = false;
  }

  function clearDepthSort() {
    dropSortResult();
    depthSorter?.release();
    compactRanges = null;
    compactRangesKey = null;
    sortTranslations = null;
  }

  // The GPU buffer is exposed for explicit diagnostics. The renderer never
  // maps it or copies it back to the CPU.
  publicAPI.getDepthSortResult = () => sortResult;
  publicAPI.getDepthSortScratchBytes = () =>
    (resultSorter ?? depthSorter)?.getScratchBytes() ?? 0;

  function detachPages() {
    if (pageStorage) splatData.setBuffer(null);
    pageStorage = null;
    shDegree = 0;
    basisKey = null;
    coefficientBuffer.setBuffer(null);
    pageOpacities = null;
    pageOpacitiesKey = null;
    checkedOrderKey = null;
    rangesKey = null;
    drawRanges = null;
  }

  const releaseResources = publicAPI.releaseGraphicsResources;
  publicAPI.releaseGraphicsResources = () => {
    clearDepthSort();
    depthSorter = null;
    failedSort = null;
    fallbackReason = null;
    detachPages();
    releaseStorage(splatData);
    releaseStorage(splatOrder);
    releaseStorage(pageOffsets);
    releaseStorage(renderHarmonics);
    dataKey = null;
    orderKey = null;
    placement = null;
    compactSprites = false;
    compactInput = false;
    offsetsKey = null;
    offsetValues = null;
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

  const usesPowerOpacity = () =>
    model.renderable.getScaleFactor() !== 0 &&
    model.renderable.getUsePowerOpacity() === true;

  // The window creates its command encoder after build traversal finishes.
  // ForwardPass traverses cameraPass before it begins any render pass.
  publicAPI.cameraPass = (prepass) => {
    if (!prepass) return;
    const { device, WebGPURenderer: renderer, WebGPUActor } = model;
    const prepared = model.renderable?.getPreparedPointPages();
    const actor = WebGPUActor?.getRenderable();
    const renderWindow = renderer?.getFirstAncestorOfType(
      'vtkWebGPURenderWindow'
    );
    if (
      !prepared?.gpuSort ||
      !prepared.storage?.isA?.('vtkWebGPUGaussianPageStorage') ||
      !actor?.getNestedVisibility()
    ) {
      clearDepthSort();
      fallbackReason = null;
    } else if (
      device &&
      renderer.getRenderable().getDraw() &&
      !renderer.getSelector() &&
      renderWindow?.getCommandEncoder()
    ) {
      updateDepthSort(prepared, actor, renderWindow);
    }
  };

  const getBindables = publicAPI.getBindables;
  publicAPI.getBindables = () =>
    shDegree
      ? [...getBindables(), coefficientBuffer, renderHarmonics]
      : getBindables();

  model.shaderReplacements.set('replaceShaderSplat', (hash, pipeline) => {
    const vertex = pipeline.getShaderDescription('vertex');
    vertex.addBuiltinInput('u32', '@builtin(vertex_index) cornerId');
    vertex.addBuiltinInput('u32', '@builtin(instance_index) instanceId');
    vertex.addBuiltinOutput('vec4<f32>', '@builtin(position) Position');
    vertex.addOutput('vec4<f32>', 'color');
    vertex.addOutput('vec2<f32>', 'offset');
    // Power opacity keeps the splat's own opacity in the color for the
    // kernel, so the page opacity reaches the fragment stage separately, with
    // the squared radius of the kernel.
    const powerOpacity = usesPowerOpacity();
    if (powerOpacity) vertex.addOutput('vec2<f32>', 'kernel', 'flat');
    vertex.setCode(
      vtkWebGPUShaderCache.substitute(
        vertex.getCode(),
        '//VTK::Splat::Kernel',
        powerOpacity
          ? ['output.kernel = vec2f(pageOpacity, bound * bound);']
          : []
      ).result
    );
    vertex.setCode(
      vtkWebGPUShaderCache.substitute(
        vertex.getCode(),
        '//VTK::Splat::Color',
        shDegree ? [harmonicsEvaluation] : []
      ).result
    );
    const declarations = [
      compactSprites
        ? [
            'struct SplatTuple { position: vec3f, rgba: u32 };',
            'struct SpriteValues { position: vec4f, scale: vec4f, rotation: vec4f, color: vec4f };',
          ].join('\n')
        : 'struct SplatTuple { position: vec4f, scale: vec4f, rotation: vec4f, color: vec4f };',

      `const usePowerOpacity = ${powerOpacity};`,
      `const pointPrimitive = ${pointPrimitive};`,
      `const snapPointToPixel = ${snapToPixel};`,
    ];
    vertex.setCode(
      vtkWebGPUShaderCache.substitute(
        vertex.getCode(),
        '//VTK::Splat::Read',
        compactSprites
          ? [
              'let point = splatData[index];',
              '  let tuple = SpriteValues(vec4f(point.position, 1.0), vec4f(1.0), vec4f(1.0, 0.0, 0.0, 0.0), unpack4x8unorm(point.rgba));',
            ]
          : 'let tuple = splatData[index];'
      ).result
    );
    const fragment = pipeline.getShaderDescription('fragment');
    fragment.setCode(
      vtkWebGPUShaderCache.substitute(
        fragment.getCode(),
        '//VTK::Splat::Kernel',
        `let kernel = ${powerOpacity ? 'input.kernel' : 'vec2f(1.0)'};`
      ).result
    );
    fragment.setCode(
      vtkWebGPUShaderCache.substitute(
        fragment.getCode(),
        '//VTK::Splat::Discard',
        opaqueSprites
          ? []
          : [
              '  if (computedColor.a <= 0.0 || computedColor.a < splatUBO.AlphaCutoff) { discard; }',
            ]
      ).result
    );
    vertex.setCode(
      vtkWebGPUShaderCache.substitute(
        vertex.getCode(),
        '//VTK::Splat::Dec',
        shDegree
          ? [...declarations, harmonicsDeclarations(shDegree)]
          : declarations
      ).result
    );
    fragment.setCode(
      vtkWebGPUShaderCache.substitute(
        fragment.getCode(),
        '//VTK::Splat::Dec',
        declarations
      ).result
    );
  });

  // Points or splats uploaded for the current input and order.
  publicAPI.getNumberOfDrawnPoints = () => drawCount;

  publicAPI.computePipelineHash = () => {
    model.pipelineHash = additive
      ? 'point-gaussian-additive'
      : 'point-gaussian';
    if (usesPowerOpacity()) model.pipelineHash += '-power-opacity';
    if (compactSprites) model.pipelineHash += '-compact-sprites';
    if (opaqueSprites) model.pipelineHash += '-opaque';
    if (pointPrimitive) model.pipelineHash += '-points';
    if (shDegree) model.pipelineHash += `-harmonics${shDegree}`;
    if (snapToPixel) model.pipelineHash += '-snapped';
  };

  publicAPI.getPipelineSettings = () => {
    if (opaqueSprites) {
      // Opaque colors replace the destination, so blending is skipped.
      const target = {
        ...model.renderEncoder.getPipelineSettings().fragment.targets[0],
      };
      delete target.blend;
      return { fragment: { targets: [target] } };
    }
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
    const { count, points, opacity, color } = attributes;
    const compact =
      mapper.getScaleFactor() === 0 &&
      points.getNumberOfComponents() === 3 &&
      !opacity &&
      !color.direct;
    const tupleLength = compact ? COMPACT_SPRITE_TUPLE_LENGTH : TUPLE_LENGTH;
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
    if (count * tupleLength * Float32Array.BYTES_PER_ELEMENT > limit) {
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
    if (
      drawCount &&
      (compact !== compactInput || !sameKey(attributes.key, dataKey))
    ) {
      const packed = compact
        ? packCompactSprites(mapper, poly, attributes)
        : null;
      if (
        compact &&
        !packed &&
        count * TUPLE_LENGTH * Float32Array.BYTES_PER_ELEMENT > limit
      ) {
        throw new Error(
          'Gaussian tuples exceed the WebGPU storage buffer limit.'
        );
      }
      const { data, ...packedPlacement } =
        packed ?? packAttributes(mapper, poly, attributes);
      if (compactSprites !== !!packed) {
        releaseStorage(splatData);
        compactSprites = !!packed;
      }
      setStorageData(model.device, splatData, data);
      placement = packedPlacement;
      compactInput = compact;
      // Mapping colors sets the range of the lookup table, so its time in the
      // key of the attributes may be out of date.
      dataKey = describeAttributes(mapper, poly).key;
    }
    if (!pageOffsets.getBuffer()) {
      setStorageData(model.device, pageOffsets, NO_PAGE_OFFSETS);
    }
  }

  // Translations from each page's origin to the stabilized center, through
  // the actor matrix, in double precision, with the page's opacity as the
  // fourth value. Uploaded only when they change.
  function updatePageOffsets(storage, actor) {
    const actorMatrix = actor.getMatrix();
    const center =
      actor.getCoordinateSystem() === vtkProp.CoordinateSystem.WORLD
        ? model.WebGPURenderer.getStabilizedCenterByReference()
        : [0, 0, 0];
    // The revision covers the origins.
    const nextKey = [
      ...objectKey(storage),
      storage.getContentsRevision(),
      pageOpacities,
      ...actorMatrix,
      ...center,
    ];
    if (sameKey(nextKey, offsetsKey)) return;
    offsetsKey = nextKey;
    const origins = storage.getPageOriginsByReference();
    const allocated = storage.getAllocationByReference();
    if (nextOffsets?.length !== allocated.length * 4) {
      nextOffsets = new Float32Array(allocated.length * 4);
    }
    nextOffsets.fill(0);
    for (let page = 0; page < allocated.length; page++) {
      if (allocated[page]) {
        nextOffsets[page * 4 + 3] = pageOpacities ? pageOpacities[page] : 1;
        const x = origins[page * 3];
        const y = origins[page * 3 + 1];
        const z = origins[page * 3 + 2];
        for (let row = 0; row < 3; row++) {
          nextOffsets[page * 4 + row] =
            actorMatrix[row * 4] * x +
            actorMatrix[row * 4 + 1] * y +
            actorMatrix[row * 4 + 2] * z +
            actorMatrix[row * 4 + 3] -
            center[row];
        }
      }
    }
    if (!sameKey(nextOffsets, offsetValues)) {
      setStorageData(model.device, pageOffsets, nextOffsets);
      [offsetValues, nextOffsets] = [nextOffsets, offsetValues];
    }
  }

  // The first vec4 holds the eye. Each page adds three padded columns.
  // Camera translation alone needs just the first vec4.
  function uploadPageBases(storage, actor) {
    const matrix = actor.getMatrix();
    const actorBasis = [
      matrix[0],
      matrix[1],
      matrix[2],
      matrix[4],
      matrix[5],
      matrix[6],
      matrix[8],
      matrix[9],
      matrix[10],
    ];
    const midpoint =
      actor.getCoordinateSystem() === vtkProp.CoordinateSystem.WORLD
        ? model.WebGPURenderer.getStabilizedCenterByReference()
        : [0, 0, 0];
    const camera = model.WebGPURenderer.getRenderable().getActiveCamera();
    const eyePosition = [...camera.getPositionByReference()];
    // The camera is placed after its model transform, and the page bases start
    // from world coordinates before it. A transform that flattens the scene has
    // no inverse and leaves the eye where it is.
    const transform = camera.getModelTransformMatrix();
    const inverse = transform && mat4.invert([], transform);
    if (inverse) {
      vec3.transformMat4(eyePosition, eyePosition, inverse);
    }
    const relativeEye = new Float32Array([
      eyePosition[0] - midpoint[0],
      eyePosition[1] - midpoint[1],
      eyePosition[2] - midpoint[2],
      0,
    ]);
    const nextKey = [
      storage,
      storage.getHarmonicsFrameRevision(),
      ...actorBasis,
    ];
    if (sameKey(basisKey, nextKey)) {
      if (!sameKey(relativeEye, lastEye)) {
        setStorageData(model.device, renderHarmonics, relativeEye);
        lastEye.set(relativeEye);
      }
      return;
    }

    if (!(Math.abs(determinant3x3(actorBasis)) > 0)) {
      throw new Error('Harmonics require an invertible actor transform.');
    }
    const worldToModel = new Float64Array(9);
    invert3x3(actorBasis, worldToModel);
    const pageBases = storage.getPageHarmonicsFramesByReference();
    const pageCount = pageBases.length / 9;
    const packed = new Float32Array(4 + pageCount * 12);
    packed.set(relativeEye);
    const worldToPage = new Float64Array(9);
    for (let pointPage = 0; pointPage < pageCount; pointPage++) {
      multiply3x3_mat3(
        pageBases.subarray(pointPage * 9, pointPage * 9 + 9),
        worldToModel,
        worldToPage
      );
      for (let col = 0; col < 3; col++) {
        const cursor = 4 + pointPage * 12 + col * 4;
        packed[cursor] = worldToPage[col];
        packed[cursor + 1] = worldToPage[3 + col];
        packed[cursor + 2] = worldToPage[6 + col];
      }
    }
    setStorageData(model.device, renderHarmonics, packed);
    lastEye.set(relativeEye);
    basisKey = nextKey;
  }

  // A caller's sorter holds one order, so it serves the first node that asks
  // in a frame. Other nodes get none and sort in a workspace of their own.
  function claimSorter(sorter, frame) {
    if (!sorter) return undefined;
    const last = sorterUses.get(sorter);
    if (last && last.node !== publicAPI) {
      // The order of this node was overwritten.
      if (resultSorter === sorter) sortKey = null;
      if (last.frame === frame) return undefined;
    }
    sorterUses.set(sorter, { node: publicAPI, frame });
    return sorter;
  }

  function updateDepthSort(prepared, actor, renderWindow) {
    const { storage, ranges, gpuSort } = prepared;
    try {
      if (
        storage.getDevice() !== model.device ||
        !storage.getBuffer() ||
        actor.getCoordinateSystem() !== vtkProp.CoordinateSystem.WORLD
      ) {
        throw new Error(
          'Gaussian GPU sort requires uploaded pages and world coordinates.'
        );
      }
      const nextRangesKey = [ranges, ...objectKey(storage)];
      if (!sameKey(nextRangesKey, compactRangesKey)) {
        const { resolved, total } = resolveRanges(storage, ranges);
        const entries = new Uint32Array(resolved.length * 2);
        let start = 0;
        resolved.forEach(([slot, length], index) => {
          entries.set([start, slot], index * 2);
          start += length;
        });
        compactRanges = { entries, total, resolved };
        compactRangesKey = nextRangesKey;
      }

      actor.computeMatrix();
      const camera = model.WebGPURenderer.getRenderable().getActiveCamera();
      const eye = camera.getPositionByReference();
      // The camera is placed after its model transform, so the splats need it
      // too. Both matrices are in row-major order here.
      const transform = camera.getModelTransformMatrix();
      const sortMatrix = transform
        ? mat4.multiply([], actor.getMatrix(), mat4.transpose([], transform))
        : actor.getMatrix();
      let distanceRange = null;
      if (gpuSort.keyBits) {
        distanceRange = gpuSort.distanceRange
          ? requireDistanceRange(gpuSort.distanceRange)
          : quantizationRange(camera, sortKey?.distanceRange);
      }
      const nextSortKey = [
        storage.getBuffer(),
        storage.getContentsRevision(),
        compactRanges,
        gpuSort,
        distanceRange,
        ...sortMatrix,
      ];
      nextSortKey.distanceRange = distanceRange;
      nextSortKey.eye = [...eye];
      const preparedSorter = claimSorter(
        gpuSort.preparedSorter,
        renderWindow.getCommandEncoder()
      );
      if (failedSort && failedSort !== gpuSort && depthSorter?.getFailure()) {
        depthSorter.release();
        depthSorter = null;
        failedSort = null;
      }
      const sortFailure = (preparedSorter ?? depthSorter)?.getFailure();
      if (sortFailure) throw new Error(sortFailure);
      if (
        preparedSorter &&
        (preparedSorter.getDevice() !== model.device ||
          preparedSorter.getDeviceGeneration() !== model.device.getGeneration())
      ) {
        throw new Error(
          'Prepared Gaussian sort belongs to another WebGPU device.'
        );
      }
      const sameInputs = sameKey(nextSortKey, sortKey);
      if (sameInputs) {
        const moved = Math.hypot(
          eye[0] - sortKey.eye[0],
          eye[1] - sortKey.eye[1],
          eye[2] - sortKey.eye[2]
        );
        // Orders change only where distances cross, and two distances
        // change by at most twice the eye's movement.
        const nearest = resultSorter?.getNearestDistance();
        if (
          moved === 0 ||
          (gpuSort.resortDistance > 0 &&
            nearest !== null &&
            nearest !== undefined &&
            moved <= gpuSort.resortDistance * nearest)
        ) {
          sortPrepared = prepared;
          return;
        }
      }
      const { entries, total } = compactRanges;
      if (!total) {
        dropSortResult();
        depthSorter?.release();
        sortResult = { buffer: null, count: 0, eye: [...eye] };
        sortedSlots = [];
        sortKey = nextSortKey;
        sortPrepared = prepared;
        awaitingSort = false;
        return;
      }

      const origins = storage.getPageOriginsByReference();
      const allocated = storage.getAllocationByReference();
      if (sortTranslations?.length !== allocated.length * 8) {
        sortTranslations = new Float32Array(allocated.length * 8);
      }
      const anchorPage = Math.floor(entries[1] / storage.getPageTupleCount());
      const [originX, originY, originZ] = origins.subarray(
        anchorPage * 3,
        anchorPage * 3 + 3
      );
      // Keep large world translations out of Float32 positional differences.
      const anchorFromEye = eye.map((coordinate, row) => {
        const m = row * 4;
        return (
          sortMatrix[m + 3] -
          coordinate +
          sortMatrix[m] * originX +
          sortMatrix[m + 1] * originY +
          sortMatrix[m + 2] * originZ
        );
      });
      for (let page = 0; page < allocated.length; page++) {
        if (allocated[page]) {
          const x = origins[page * 3] - originX;
          const y = origins[page * 3 + 1] - originY;
          const z = origins[page * 3 + 2] - originZ;
          for (let row = 0; row < 3; row++) {
            const m = row * 4;
            const translated =
              sortMatrix[m] * x + sortMatrix[m + 1] * y + sortMatrix[m + 2] * z;
            const index = page * 8 + row;
            sortTranslations[index] = translated;
            sortTranslations[index + 4] = translated - sortTranslations[index];
          }
        }
      }
      const device = model.device;
      const sorter =
        preparedSorter ??
        (depthSorter ??= createDepthSorter(device, () => {
          requestAnimationFrame(() => {
            if (
              !publicAPI.isDeleted() &&
              awaitingSort &&
              renderWindow.getDevice() === device &&
              model.renderable?.getPreparedPointPages()?.gpuSort
            ) {
              renderWindow.getRenderable().render();
            }
          });
        }));
      const buffer = sorter.encode(
        renderWindow.getCommandEncoder(),
        storage.getBuffer().getHandle(),
        total,
        storage.getPageTupleCount(),
        entries,
        sortTranslations,
        sortMatrix,
        anchorFromEye,
        {
          ...gpuSort,
          distanceRange,
          readNearest: gpuSort.resortDistance > 0,
          // An eye movement alone keeps an earlier nearest distance usable. A
          // sorter taken over from another node has that node's distance.
          forgetNearest: !sameInputs || resultSorter !== sorter,
        }
      );
      if (!buffer) {
        if (preparedSorter)
          throw new Error('Published Gaussian sort is not ready.');
        // While the workspace grows, keep drawing the last order if all of
        // its slots are still in the current ranges. An empty order is not
        // kept, so that the caller's CPU order draws meanwhile. Neither is an
        // order in a caller's sorter, which another node or the caller may
        // have overwritten or released.
        if (
          resultSorter === depthSorter &&
          sortResult?.count &&
          sortPrepared?.storage === storage &&
          slotsWithin(sortedSlots, compactRanges.resolved)
        ) {
          sortPrepared = prepared;
        } else {
          dropSortResult();
        }
        awaitingSort = true;
        return;
      }
      awaitingSort = false;
      resultSorter = sorter;
      sortResult = { buffer, count: total, eye: [...eye] };
      sortedSlots = compactRanges.resolved;
      sortKey = nextSortKey;
      sortPrepared = prepared;
      fallbackReason = null;
      fallbackConfig = null;
    } catch (error) {
      dropSortResult();
      depthSorter?.release();
      if (depthSorter?.getFailure()) failedSort = gpuSort;
      const reason = error.message;
      const notify = () => {
        if (fallbackReason === reason && fallbackConfig === gpuSort) return;
        fallbackReason = reason;
        fallbackConfig = gpuSort;
        if (gpuSort.onFallback) gpuSort.onFallback(reason);
        else vtkWarningMacro(reason);
      };
      if (gpuSort.onFallback) {
        queueMicrotask(() => {
          if (model.renderable?.getPreparedPointPages() === prepared) notify();
        });
      } else {
        notify();
      }
    }
  }

  function updatePages(prepared, actor) {
    const { storage, order = null, ranges = null, gpuSort } = prepared;
    const pointPages = storage.isA('vtkWebGPUPointPageStorage');
    // Nothing drawn also forgets what was counted, so that the same order or
    // ranges are counted again when they next draw.
    const drawNothing = () => {
      drawCount = 0;
      orderKey = null;
      checkedOrderKey = null;
      rangesKey = null;
      drawRanges = null;
    };
    if (
      (gpuSort || pointPages) &&
      (storage.getDevice() !== model.device || !storage.getBuffer())
    ) {
      // A replacement device needs the caller to repopulate the pages. Zeroed
      // Gaussian tuples draw nothing, but a zeroed point tuple is a black
      // point, so point pages wait for the caller as sorted pages do.
      drawNothing();
      return;
    }
    // These describe the bound tuples, so tuples packed from the input keep
    // theirs until pages replace them.
    compactSprites = pointPages;
    pageAlpha = prepared.alphaMode === 'blend';
    if (pageStorage !== storage) {
      detachPages();
      // Leaving the polydata path: its tuple buffer is mapper-owned.
      releaseStorage(splatData);
      dataKey = null;
      orderKey = null;
      placement = null;
      pageStorage = storage;
    }
    storage.attachDevice(model.device);
    splatData.setBuffer(storage.getBuffer());
    shDegree = storage.getHarmonicDegree?.() ?? 0;
    coefficientBuffer.setBuffer(shDegree ? storage.getHarmonicsBuffer() : null);

    if (gpuOrderBound && (!gpuSort || sortPrepared !== prepared)) {
      dropSortResult();
    }
    if (gpuSort && sortResult && sortPrepared === prepared) {
      if (!gpuOrderBound) releaseStorage(splatOrder);
      splatOrder.setBuffer(sortResult.buffer);
      gpuOrderBound = true;
      orderKey = null;
      checkedOrderKey = null;
      rangesKey = null;
      drawRanges = null;
      drawCount = sortResult.count;
      useOrder = true;
    } else if (order) {
      const nextOrderKey = objectKey(order);
      if (!sameKey(nextOrderKey, checkedOrderKey)) {
        orderPages = pagesOfOrder(model.device, storage, order);
        checkedOrderKey = nextOrderKey;
      }
      // Pages can be released while the order stays. Pages past the last one
      // read undefined.
      const allocated = storage.getAllocationByReference();
      if (!orderPages.every((page) => allocated[page])) {
        throw new Error('Prepared page order must reference allocated pages.');
      }
      if (!sameKey(nextOrderKey, orderKey)) {
        const slots = order.getData();
        setStorageData(
          model.device,
          splatOrder,
          slots.length ? slots : IMPLICIT_ORDER
        );
        orderKey = nextOrderKey;
        drawCount = slots.length;
      }
      rangesKey = null;
      drawRanges = null;
      useOrder = true;
    } else if (gpuSort) {
      // Without a valid sort, wait for the caller's CPU order.
      drawNothing();
    } else {
      // Ranges are replaced, never edited, so they resolve once per
      // allocation state.
      const nextRangesKey = [
        ranges,
        prepared.rangeAttributes,
        ...objectKey(storage),
      ];
      if (!sameKey(nextRangesKey, rangesKey)) {
        const { resolved, total } = publicAPI.resolvePageRanges(
          storage,
          ranges ?? new Uint32Array(),
          prepared
        );
        rangesKey = nextRangesKey;
        drawRanges = resolved;
        drawCount = total;
      }
      if (!splatOrder.getBuffer()) {
        setStorageData(model.device, splatOrder, IMPLICIT_ORDER);
      }
      orderKey = null;
      checkedOrderKey = null;
      useOrder = false;
    }
    // Range opacities are replaced, never edited.
    const { rangeOpacities = null } = prepared;
    const nextOpacitiesKey = [
      ranges,
      rangeOpacities,
      storage.getPageCount(),
      pageAlpha,
    ];
    if (!sameKey(nextOpacitiesKey, pageOpacitiesKey)) {
      if (rangeOpacities && compactSprites && !pageAlpha) {
        throw new Error(
          "Range opacities require Gaussian page storage or point pages with alphaMode 'blend'."
        );
      }
      pageOpacities = rangeOpacities
        ? pageOpacitiesFromRanges(storage, ranges, rangeOpacities)
        : null;
      pageOpacitiesKey = nextOpacitiesKey;
    }
    updatePageOffsets(storage, actor);
    if (shDegree) uploadPageBases(storage, actor);
  }

  publicAPI.updateBuffers = () => {
    const mapper = model.renderable;
    const actor = model.WebGPUActor.getRenderable();
    const property = actor.getProperty();
    actor.computeMatrix();
    mat4.transpose(matrix, actor.getMatrix());
    if (pageStorage) {
      // Page offsets carry the translation.
      matrix[12] = 0;
      matrix[13] = 0;
      matrix[14] = 0;
    } else {
      mat4.translate(matrix, matrix, placement.shift);
      if (actor.getCoordinateSystem() === vtkProp.CoordinateSystem.WORLD) {
        const center = model.WebGPURenderer.getStabilizedCenterByReference();
        matrix[12] -= center[0];
        matrix[13] -= center[1];
        matrix[14] -= center[2];
      }
    }

    model.UBO.setArray('MCSC', matrix);
    const splats = mapper.getScaleFactor() !== 0;
    model.UBO.setValue('AlphaCutoff', splats ? mapper.getAlphaCutoff() : 0);
    model.UBO.setValue('Dilation', splats ? mapper.getScreenDilation() : 0);
    model.UBO.setValue(
      'DilationCompensation',
      Number(mapper.getScreenDilationCompensation())
    );
    model.UBO.setValue(
      'MinimumPixelRadius',
      splats ? mapper.getMinimumPixelRadius() : 0
    );
    model.UBO.setArray('Color', [...property.getColor(), 1]);
    model.UBO.setArray('Lowpass', [...mapper.getLowpassMatrixByReference(), 0]);
    model.UBO.setValue(
      'UseColor',
      Number(pageStorage ? 1 : placement.hasColors)
    );
    // Point page tuples carry no opacity, so blended pages take the alpha of
    // their colour and opaque pages an opacity of one.
    model.UBO.setValue(
      'UseOpacity',
      Number(pageStorage ? !pageAlpha : placement.hasOpacity)
    );
    model.UBO.setValue('UseOrder', Number(useOrder));
    model.UBO.setValue('PageTuples', pageStorage?.getPageTupleCount() ?? 0);
    model.UBO.setValue('Opacity', property.getOpacity());
    model.UBO.setValue('ScaleFactor', mapper.getScaleFactor());
    model.UBO.setValue('BoundScale', mapper.getBoundScale());
    model.UBO.setValue('PointSize', property.getPointSize());
    model.UBO.sendIfNeeded(model.device);
  };

  // Page ranges draw as separate instance ranges; the instance index is the
  // storage slot.
  const drawInstances = publicAPI.draw;
  publicAPI.draw = (renderEncoder) => {
    if (!drawRanges && !pointPrimitive) {
      drawInstances(renderEncoder);
      return;
    }
    const pipeline = renderEncoder.getBoundPipeline();
    renderEncoder.activateBindGroup(model.bindGroup);
    model.WebGPURenderer.bindUBO(renderEncoder);
    pipeline.bindVertexInput(renderEncoder, model.vertexInput);
    let remaining = model.numberOfInstances;
    for (const [firstSlot, count] of drawRanges ?? [[0, remaining]]) {
      if (remaining <= 0) break;
      const instances = Math.min(count, remaining);
      if (pointPrimitive) {
        // The vertex index is the instance index of the quad path.
        renderEncoder.draw(instances, 1, firstSlot, 0);
      } else {
        renderEncoder.draw(model.numberOfVertices, instances, 0, firstSlot);
      }
      remaining -= instances;
    }
  };

  // Whether sprites can be single-pixel point primitives. Sprite mappers
  // override it.
  publicAPI.canUsePointPrimitives = () => false;

  // [firstSlot, count] draws and their instance total for prepared ranges.
  // Sprite mappers override it to read per-range attributes.
  publicAPI.resolvePageRanges = (storage, ranges) =>
    resolveRanges(storage, ranges);

  function update(mapper) {
    const prepared = mapper.getPreparedPointPages();
    if (prepared) {
      const pointPages =
        prepared.storage?.isA?.('vtkWebGPUPointPageStorage') === true;
      if (
        !pointPages &&
        !prepared.storage?.isA?.('vtkWebGPUGaussianPageStorage')
      ) {
        throw new Error('Prepared point pages require a page storage.');
      }
      if (
        pointPages &&
        (!mapper.isA('vtkPointSpriteMapper') ||
          mapper.getScaleFactor() !== 0 ||
          prepared.order ||
          prepared.gpuSort)
      ) {
        throw new Error(
          'Point page storage requires a vtkPointSpriteMapper with scaleFactor 0 and ranges.'
        );
      }
      const { alphaMode } = prepared;
      if (
        alphaMode !== undefined &&
        (!pointPages || (alphaMode !== 'opaque' && alphaMode !== 'blend'))
      ) {
        throw new Error(
          "alphaMode requires point page storage and is 'opaque' or 'blend'."
        );
      }
      updatePages(prepared, model.WebGPUActor.getRenderable());
      return true;
    }
    if (pageStorage) detachPages();
    if (!mapper.getStatic()) mapper.update();
    const poly = mapper.getInputData();
    if (!poly?.getPoints()?.getNumberOfPoints()) {
      if (placement || orderKey) publicAPI.releaseGraphicsResources();
      return false;
    }
    if (mapper.getScaleFactor() !== 0 && mapper.getSplatShaderCode()) {
      if (!warnedCustomShader) {
        vtkWarningMacro('WebGPU Gaussian splats do not support custom GLSL.');
        warnedCustomShader = true;
      }
      return false;
    }
    updateData(mapper, poly, describeAttributes(mapper, poly));
    return true;
  }

  function render(prepass, opaque) {
    if (!prepass || !model.device || model.WebGPURenderer.getSelector()) return;
    const mapper = model.renderable;
    try {
      if (!update(mapper)) return;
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
    const property = model.WebGPUActor.getRenderable().getProperty();
    // Point pages draw their colours opaque unless their alpha is blended.
    opaqueSprites =
      opaque &&
      !additive &&
      compactSprites &&
      (pageStorage !== null ? !pageAlpha : placement.opaqueColors) &&
      property.getOpacity() >= 1;
    pointPrimitive = opaqueSprites && publicAPI.canUsePointPrimitives();
    model.topology = pointPrimitive ? 'point-list' : 'triangle-strip';
    model.numberOfVertices = pointPrimitive ? 1 : 4;
    const encoder = model.WebGPURenderer.getRenderEncoder();
    snapToPixel =
      pointPrimitive &&
      (encoder.getPipelineSettings().multisample?.count ?? 1) > 1;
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
  model.UBO.addEntry('PageTuples', 'u32');
  model.UBO.addEntry('Opacity', 'f32');
  model.UBO.addEntry('ScaleFactor', 'f32');
  model.UBO.addEntry('BoundScale', 'f32');
  model.UBO.addEntry('PointSize', 'f32');
  model.UBO.addEntry('AlphaCutoff', 'f32');
  model.UBO.addEntry('Dilation', 'f32');
  model.UBO.addEntry('DilationCompensation', 'u32');
  model.UBO.addEntry('MinimumPixelRadius', 'f32');
  vtkWebGPUPointGaussianMapper(publicAPI, model);
}

export const newInstance = macro.newInstance(
  extend,
  'vtkWebGPUPointGaussianMapper'
);
export default { newInstance, extend };
registerOverride('vtkPointGaussianMapper', newInstance);
