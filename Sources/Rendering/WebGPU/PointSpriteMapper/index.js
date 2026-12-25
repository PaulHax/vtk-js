import macro from 'vtk.js/Sources/macros';
import { sameKey } from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/helpers';
import {
  newStorageArray,
  releaseStorageArray,
  setStorageArrayData,
} from 'vtk.js/Sources/Rendering/WebGPU/Helpers/StorageArray';
import vtkWebGPUPointGaussianMapper from 'vtk.js/Sources/Rendering/WebGPU/PointGaussianMapper';
import vtkWebGPUShaderCache from 'vtk.js/Sources/Rendering/WebGPU/ShaderCache';
import { registerOverride } from 'vtk.js/Sources/Rendering/WebGPU/ViewNodeFactory';

// A bound array must contain at least one element.
const NO_ROWS = new Float32Array(4);

// Per-page rows (vec4: point size, world size, fade, unused) and what the
// drawn ranges need from the pipeline. Ranges with a zero count or fade are
// dropped, so they cost no draw. Rows are looked up by page in the shader, so
// ranges that share a page must share their row. Fades replace the attributes
// in every frame, so ranges and attributes, three values each, are read by
// index, without a view or an array per range.
function pageRowsFromRanges(storage, ranges, rangeAttributes) {
  if (!(ranges instanceof Uint32Array) || ranges.length % 3) {
    throw new Error(
      'Prepared page ranges require Uint32 [page, first, count].'
    );
  }
  if (
    !(rangeAttributes instanceof Float32Array) ||
    rangeAttributes.length !== ranges.length
  ) {
    throw new Error(
      'Range attributes require one Float32 [pointSize, worldSize, fade] row per range.'
    );
  }
  const pageCount = storage.getPageCount();
  const rows = new Float32Array(pageCount * 4);
  const assigned = new Uint8Array(pageCount);
  const drawnRanges = new Uint32Array(ranges.length);
  let drawnLength = 0;
  let maximumPointSize = 0;
  let worldSized = false;
  let dithered = false;
  for (let i = 0; i < ranges.length; i += 3) {
    const pointSize = rangeAttributes[i];
    const worldSize = rangeAttributes[i + 1];
    const fade = rangeAttributes[i + 2];
    if (
      !(pointSize >= 0 && pointSize < Infinity) ||
      !(worldSize >= 0 && worldSize < Infinity) ||
      !(fade >= -1 && fade <= 1)
    ) {
      throw new Error(
        'Range attributes require finite non-negative sizes and a fade in [-1, 1].'
      );
    }
    if (ranges[i + 2] && fade !== 0) {
      const page = ranges[i];
      if (page >= pageCount) {
        throw new Error(
          'Prepared page ranges must stay inside allocated pages.'
        );
      }
      const row = page * 4;
      if (
        assigned[page] &&
        (rows[row] !== pointSize ||
          rows[row + 1] !== worldSize ||
          rows[row + 2] !== fade)
      ) {
        throw new Error('Ranges that share a page need the same attributes.');
      }
      rows[row] = pointSize;
      rows[row + 1] = worldSize;
      rows[row + 2] = fade;
      assigned[page] = 1;
      drawnRanges[drawnLength] = page;
      drawnRanges[drawnLength + 1] = ranges[i + 1];
      drawnRanges[drawnLength + 2] = ranges[i + 2];
      drawnLength += 3;
      maximumPointSize = Math.max(maximumPointSize, pointSize);
      worldSized ||= worldSize > 0;
      dithered ||= Math.abs(fade) < 1;
    }
  }
  return {
    rows,
    drawnRanges: drawnRanges.subarray(0, drawnLength),
    maximumPointSize,
    worldSized,
    dithered,
  };
}

// ----------------------------------------------------------------------------
// vtkWebGPUPointSpriteMapper methods
// ----------------------------------------------------------------------------

function vtkWebGPUPointSpriteMapper(publicAPI, model) {
  model.classHierarchy.push('vtkWebGPUPointSpriteMapper');

  const superClass = { ...publicAPI };

  const pageRows = newStorageArray('pageRows', 'vec4f');
  model.additionalBindables.push(pageRows);
  // Rows last uploaded, and what the ranges they came from need.
  let uploadedRows = null;
  let rowState = null;

  // Row state of the prepared pages being drawn, or null when sizes come
  // from the actor and mapper.
  const activeRows = () =>
    model.renderable.getPreparedPointPages()?.rangeAttributes ? rowState : null;
  // Whether a drawn range has a fade strictly between -1 and 1.
  const isDithered = () => activeRows()?.dithered === true;
  const usesDiscMask = () =>
    model.renderable.getCircle() &&
    model.renderEncoder?.getPipelineSettings().multisample?.count === 4;

  publicAPI.getNumberOfDrawnPoints = () => {
    const uploaded = superClass.getNumberOfDrawnPoints();
    const maximum = model.renderable.getMaximumPointCount();
    return maximum < 0 ? uploaded : Math.min(uploaded, maximum);
  };

  publicAPI.resolvePageRanges = (storage, ranges, prepared) => {
    const { rangeAttributes } = prepared;
    if (!rangeAttributes) {
      rowState = null;
      return superClass.resolvePageRanges(storage, ranges, prepared);
    }
    if (!storage.isA('vtkWebGPUPointPageStorage')) {
      throw new Error('Range attributes require point page storage.');
    }
    const { rows, drawnRanges, maximumPointSize, worldSized, dithered } =
      pageRowsFromRanges(storage, ranges, rangeAttributes);
    const resolved = superClass.resolvePageRanges(
      storage,
      drawnRanges,
      prepared
    );
    if (!sameKey(rows, uploadedRows)) {
      setStorageArrayData(model.device, pageRows, rows);
      uploadedRows = rows;
    }
    rowState = { maximumPointSize, worldSized, dithered };
    return resolved;
  };

  const releaseResources = publicAPI.releaseGraphicsResources;
  publicAPI.releaseGraphicsResources = () => {
    releaseStorageArray(pageRows);
    uploadedRows = null;
    rowState = null;
    releaseResources();
  };
  publicAPI.delete = macro.chain(
    publicAPI.releaseGraphicsResources,
    publicAPI.delete
  );

  // Shapes simple points only; splats keep the Gaussian footprint.
  //
  // center.w is the view depth under a perspective projection and 1 under a
  // parallel one, so dividing by it turns a model-space diameter into pixels.
  // Half the viewport height times the projection's vertical scale gives
  // pixels per view unit at unit depth, and the first column of the model to
  // view matrix carries the actor's scale, assumed isotropic. The scaled
  // point size is the floor of a world size. With range rows, the row of the
  // tuple's page replaces the actor point size and the mapper world size.
  model.shaderReplacements.set('replaceShaderPointSize', (hash, pipeline) => {
    const vertex = pipeline.getShaderDescription('vertex');
    vertex.addOutput('vec2<f32>', 'pointCoord');
    const dithered = isDithered();
    if (dithered) vertex.addOutput('f32', 'fade', 'flat');
    vertex.setCode(
      vtkWebGPUShaderCache.substitute(
        vertex.getCode(),
        '//VTK::PointSize::Impl',
        [
          '    var worldSize = splatUBO.WorldSize;',
          '    if (splatUBO.PageRows != 0u) {',
          '      let row = pageRows[index / splatUBO.PageTuples];',
          '      pointSize = row.x;',
          '      worldSize = row.y;',
          ...(dithered ? ['      output.fade = row.z;'] : []),
          '    }',
          '    pointSize = pointSize * splatUBO.PointSizeScale;',
          '    if (worldSize > 0.0) {',
          '      let actorScale = length(modelToView[0].xyz);',
          '      let pixelsPerUnit = 0.5 * rendererUBO.viewportSize.y * abs(projection[1].y);',
          '      pointSize = max(worldSize * splatUBO.PointSizeScale * actorScale * pixelsPerUnit / center.w, pointSize);',
          '    }',
        ]
      ).result
    );
    // A disc of less than about 1.5 rendered pixels can hold no pixel center.
    // Such a point fills its square, unless a mask tests samples instead.
    vertex.setCode(
      vtkWebGPUShaderCache.substitute(
        vertex.getCode(),
        '//VTK::PointCoord::Impl',
        usesDiscMask()
          ? ['output.pointCoord = corner;']
          : [
              'output.pointCoord = select(vec2f(0.0), corner, splatUBO.Circle != 0u && pointSize * renderScale >= 1.5);',
            ]
      ).result
    );
  });

  // Fully opaque squares can use early depth testing.
  // Discs mask individual MSAA samples. Opposite 4x4 dither masks let
  // fades f and f - 1 cover each pixel exactly once.
  model.shaderReplacements.set('replaceShaderPointShape', (hash, pipeline) => {
    const fragment = pipeline.getShaderDescription('fragment');
    const code = [];
    if (usesDiscMask()) {
      fragment.addBuiltinOutput('u32', '@builtin(sample_mask) sampleMask');
      code.push(
        '  let coordDx = dpdx(input.pointCoord);',
        '  let coordDy = dpdy(input.pointCoord);',
        '  let sampleOffsets = array<vec2f, 4>(vec2f(-0.125, -0.375), vec2f(0.375, -0.125), vec2f(-0.375, 0.125), vec2f(0.125, 0.375));',
        '  output.sampleMask = 0u;',
        '  for (var i = 0u; i < 4u; i++) {',
        '    let position = input.pointCoord + sampleOffsets[i].x * coordDx + sampleOffsets[i].y * coordDy;',
        '    if (dot(position, position) <= 1.0) { output.sampleMask |= 1u << i; }',
        '  }'
      );
    } else if (model.renderable.getCircle()) {
      code.push(
        '  if (dot(input.pointCoord, input.pointCoord) > 1.0) { discard; }'
      );
    }
    if (isDithered()) {
      fragment.addBuiltinInput('vec4<f32>', '@builtin(position) fragPos');
      code.push(
        '  var bayer = array<u32, 16>(0u, 8u, 2u, 10u, 12u, 4u, 14u, 6u, 3u, 11u, 1u, 9u, 15u, 7u, 13u, 5u);',
        '  let cell = vec2u(input.fragPos.xy) % vec2u(4u);',
        '  let threshold = (f32(bayer[cell.y * 4u + cell.x]) + 0.5) / 16.0;',
        '  if (select(threshold >= input.fade, threshold < 1.0 + input.fade, input.fade < 0.0)) { discard; }'
      );
    }
    fragment.setCode(
      vtkWebGPUShaderCache.substitute(
        fragment.getCode(),
        '//VTK::PointShape::Impl',
        code
      ).result
    );
  });

  // Square sprites of at most one pixel rasterize as point primitives.
  publicAPI.canUsePointPrimitives = () => {
    const mapper = model.renderable;
    if (mapper.getCircle()) return false;
    const rows = activeRows();
    if (rows) {
      return (
        !rows.worldSized &&
        rows.maximumPointSize * mapper.getPointSizeScale() <= 1
      );
    }
    const property = model.WebGPUActor.getRenderable().getProperty();
    return (
      mapper.getWorldSize() <= 0 &&
      property.getPointSize() * mapper.getPointSizeScale() <= 1
    );
  };

  publicAPI.computePipelineHash = () => {
    superClass.computePipelineHash();
    model.pipelineHash = `point-sprite-${model.pipelineHash}`;
    if (model.renderable.getCircle()) model.pipelineHash += '-circle';
    if (usesDiscMask()) model.pipelineHash += '-sample-mask';
    if (isDithered()) model.pipelineHash += '-dither';
  };

  publicAPI.updateBuffers = () => {
    const mapper = model.renderable;
    if (!pageRows.getBuffer()) {
      setStorageArrayData(model.device, pageRows, NO_ROWS);
    }
    model.UBO.setValue('PointSizeScale', mapper.getPointSizeScale());
    model.UBO.setValue('WorldSize', mapper.getWorldSize());
    model.UBO.setValue('Circle', Number(Boolean(mapper.getCircle())));
    model.UBO.setValue('PageRows', Number(activeRows() !== null));
    superClass.updateBuffers();
  };
}

// ----------------------------------------------------------------------------
// Object factory
// ----------------------------------------------------------------------------

export function extend(publicAPI, model, initialValues = {}) {
  vtkWebGPUPointGaussianMapper.extend(publicAPI, model, initialValues);
  model.UBO.addEntry('PointSizeScale', 'f32');
  model.UBO.addEntry('WorldSize', 'f32');
  model.UBO.addEntry('Circle', 'u32');
  model.UBO.addEntry('PageRows', 'u32');

  vtkWebGPUPointSpriteMapper(publicAPI, model);
}

// ----------------------------------------------------------------------------

export const newInstance = macro.newInstance(
  extend,
  'vtkWebGPUPointSpriteMapper'
);

// ----------------------------------------------------------------------------

export default { newInstance, extend };

// Register ourself to WebGPU backend if imported
registerOverride('vtkPointSpriteMapper', newInstance);
