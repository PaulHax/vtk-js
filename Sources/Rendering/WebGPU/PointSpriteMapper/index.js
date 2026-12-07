import macro from 'vtk.js/Sources/macros';
import vtkWebGPUPointGaussianMapper from 'vtk.js/Sources/Rendering/WebGPU/PointGaussianMapper';
import vtkWebGPUShaderCache from 'vtk.js/Sources/Rendering/WebGPU/ShaderCache';
import { registerOverride } from 'vtk.js/Sources/Rendering/WebGPU/ViewNodeFactory';

// ----------------------------------------------------------------------------
// vtkWebGPUPointSpriteMapper methods
// ----------------------------------------------------------------------------

function vtkWebGPUPointSpriteMapper(publicAPI, model) {
  model.classHierarchy.push('vtkWebGPUPointSpriteMapper');

  const superClass = { ...publicAPI };

  publicAPI.getNumberOfDrawnPoints = () => {
    const uploaded = superClass.getNumberOfDrawnPoints();
    const maximum = model.renderable.getMaximumPointCount();
    return maximum < 0 ? uploaded : Math.min(uploaded, maximum);
  };

  // Shapes simple points only; splats keep the Gaussian footprint.
  //
  // center.w is the view depth under a perspective projection and 1 under a
  // parallel one, so dividing by it turns a model-space diameter into pixels.
  // Half the viewport height times the projection's vertical scale gives
  // pixels per view unit at unit depth, and the first column of the model to
  // view matrix carries the actor's scale, assumed isotropic. The scaled
  // actor point size is the floor that keeps distant points visible.
  model.shaderReplacements.set('replaceShaderPointSize', (hash, pipeline) => {
    const vertex = pipeline.getShaderDescription('vertex');
    vertex.addOutput('vec2<f32>', 'pointCoord');
    vertex.setCode(
      vtkWebGPUShaderCache.substitute(
        vertex.getCode(),
        '//VTK::PointSize::Impl',
        [
          '    pointSize = pointSize * splatUBO.PointSizeScale;',
          '    if (splatUBO.WorldSize > 0.0) {',
          '      let actorScale = length(modelToView[0].xyz);',
          '      let pixelsPerUnit = 0.5 * rendererUBO.viewportSize.y * abs(projection[1].y);',
          '      pointSize = max(splatUBO.WorldSize * splatUBO.PointSizeScale * actorScale * pixelsPerUnit / center.w, pointSize);',
          '    }',
          '    output.pointCoord = corner * f32(splatUBO.Circle);',
        ]
      ).result
    );
  });

  // Only round points discard fragments, so square opaque points keep early
  // depth rejection.
  model.shaderReplacements.set('replaceShaderPointShape', (hash, pipeline) => {
    const fragment = pipeline.getShaderDescription('fragment');
    fragment.setCode(
      vtkWebGPUShaderCache.substitute(
        fragment.getCode(),
        '//VTK::PointShape::Impl',
        model.renderable.getCircle()
          ? [
              '  if (dot(input.pointCoord, input.pointCoord) > 1.0) { discard; }',
            ]
          : []
      ).result
    );
  });

  // Square sprites of at most one pixel rasterize as point primitives.
  publicAPI.canUsePointPrimitives = () => {
    const mapper = model.renderable;
    const property = model.WebGPUActor.getRenderable().getProperty();
    return (
      !mapper.getCircle() &&
      mapper.getWorldSize() <= 0 &&
      property.getPointSize() * mapper.getPointSizeScale() <= 1
    );
  };

  publicAPI.computePipelineHash = () => {
    superClass.computePipelineHash();
    model.pipelineHash = `point-sprite-${model.pipelineHash}`;
    if (model.renderable.getCircle()) model.pipelineHash += '-circle';
  };

  publicAPI.updateBuffers = () => {
    const mapper = model.renderable;
    model.UBO.setValue('PointSizeScale', mapper.getPointSizeScale());
    model.UBO.setValue('WorldSize', mapper.getWorldSize());
    model.UBO.setValue('Circle', Number(Boolean(mapper.getCircle())));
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
