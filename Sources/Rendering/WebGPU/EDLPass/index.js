import macro from 'vtk.js/Sources/macros';
import vtkRenderPass from 'vtk.js/Sources/Rendering/SceneGraph/RenderPass';
import vtkWebGPUFullScreenQuad from 'vtk.js/Sources/Rendering/WebGPU/FullScreenQuad';
import vtkWebGPURenderEncoder from 'vtk.js/Sources/Rendering/WebGPU/RenderEncoder';
import vtkWebGPUShaderCache from 'vtk.js/Sources/Rendering/WebGPU/ShaderCache';
import vtkWebGPUUniformBuffer from 'vtk.js/Sources/Rendering/WebGPU/UniformBuffer';

const { vtkErrorMacro } = macro;

// Match the depth scale and sample weight in vtkEDLShadeFS.glsl.
const DEPTH_SCALE = 100;

// The rows z and w of the matrix from clip to view coordinates are the same
// for every fragment. The vertex stage computes them, because renderers with
// different cameras can share the pass and its uniform buffer.
const vertexViewRows = `
  let viewRows = transpose(rendererUBO.SCVCMatrix * rendererUBO.PCSCMatrix);
  output.viewZ = viewRows[2];
  output.viewW = viewRows[3];
`;

const fragmentShader = `
//VTK::Renderer::Dec

//VTK::Mapper::Dec

//VTK::TCoord::Dec

//VTK::RenderEncoder::Dec

//VTK::IOStructs::Dec

// Even indices lie on the axes.
const sampleDirections = array<vec2f, 8>(
  vec2f(1.0, 0.0),
  vec2f(0.70710678, 0.70710678),
  vec2f(0.0, 1.0),
  vec2f(-0.70710678, 0.70710678),
  vec2f(-1.0, 0.0),
  vec2f(-0.70710678, -0.70710678),
  vec2f(0.0, -1.0),
  vec2f(0.70710678, -0.70710678)
);

fn eyeDepth(clipPos: vec4f, viewZ: vec4f, viewW: vec4f) -> f32
{
  return -dot(viewZ, clipPos) / dot(viewW, clipPos);
}

@fragment
fn main(
//VTK::IOStructs::Input
)
//VTK::IOStructs::Output
{
  var output: fragmentOutput;

  let pixel = vec2i(input.fragPos.xy);
  let pixelDepth = textureLoad(opaquePassDepthTexture, pixel, 0);
  if (pixelDepth == 0.0) { discard; }

  let renderScale = rendererUBO.renderScale;
  let lowerBound = rendererUBO.viewportOrigin * renderScale;
  let upperBound = (rendererUBO.viewportOrigin + rendererUBO.viewportSize) *
    renderScale;
  let firstTexel = vec2i(floor(lowerBound + vec2f(1e-3)));
  let lastTexel = vec2i(ceil(upperBound - vec2f(1e-3))) - vec2i(1);

  let isPerspective = rendererUBO.VCPCMatrix[2][3] != 0.0;
  let frustumHeight = 2.0 / abs(rendererUBO.VCPCMatrix[1][1]);
  // The projection uses canvas pixels, even for a reduced target.
  let clipPerPixel = vec2f(2.0, -2.0) /
    (rendererUBO.viewportSize * renderScale);
  let clipOrigin = vec2f(-1.0, 1.0) - lowerBound * clipPerPixel;
  let center = vec4f(
    input.fragPos.xy * clipPerPixel + clipOrigin, pixelDepth, 1.0);
  let logEyeZ =
    log(max(eyeDepth(center, input.viewZ, input.viewW), 1e-30));
  let sampleRadius = max(vec2f(1.0), mapperUBO.radius * renderScale);
  let directionStep = 8u / mapperUBO.neighbourCount;

  var response = 0.0;
  for (var i = 0u; i < 8u; i += directionStep)
  {
    let delta = round(sampleDirections[i] * sampleRadius);
    let samplePixel = clamp(pixel + vec2i(delta), firstTexel, lastTexel);
    if (all(samplePixel == pixel)) { continue; }
    let depth = textureLoad(opaquePassDepthTexture, samplePixel, 0);
    if (depth == 0.0) { continue; }
    let neighbor = vec4f(
      (vec2f(samplePixel) + vec2f(0.5)) * clipPerPixel + clipOrigin,
      depth, 1.0);
    // Normalize by view height only for parallel cameras. Their w is constant,
    // and subtracting the positions first stays exact far from the camera.
    var depthGap = 0.0;
    if (isPerspective) {
      depthGap = logEyeZ -
        log(max(eyeDepth(neighbor, input.viewZ, input.viewW), 1e-30));
    } else {
      depthGap = dot(input.viewZ, neighbor - center) /
        (input.viewW.w * frustumHeight);
    }
    let distance = length(vec2f(samplePixel - pixel) / renderScale);
    response += max(0.0, depthGap) / distance;
  }

  let brightness = exp(-mapperUBO.responseScale * response);
  var computedColor: vec4f = vec4f(brightness, brightness, brightness, 1.0);

  //VTK::RenderEncoder::Impl
  return output;
}
`;

function createResources(device) {
  const encoder = vtkWebGPURenderEncoder.newInstance({ label: 'edlPass' });
  // WebGPU forbids sampling an attached depth texture.
  encoder.setDescription({
    colorAttachments: [{ view: null, loadOp: 'load', storeOp: 'store' }],
  });
  encoder.setPipelineHash('edl');
  encoder.setPipelineSettings({
    primitive: { cullMode: 'none' },
    fragment: {
      targets: [
        {
          format: 'rgba16float',
          // Multiply RGB without changing opacity.
          blend: {
            color: { srcFactor: 'dst', dstFactor: 'zero' },
            alpha: { srcFactor: 'zero', dstFactor: 'one' },
          },
        },
      ],
    },
  });

  const uniforms = vtkWebGPUUniformBuffer.newInstance({ label: 'mapperUBO' });
  uniforms.addEntry('responseScale', 'f32');
  uniforms.addEntry('radius', 'f32');
  uniforms.addEntry('neighbourCount', 'u32');
  const quad = vtkWebGPUFullScreenQuad.newInstance();
  quad.setDevice(device);
  quad.setPipelineHash('edlfsq');
  quad.setUBO(uniforms);
  quad.setFragmentShaderTemplate(fragmentShader);
  quad.getShaderReplacements().set('replaceShaderTCoord', (hash, pipeline) => {
    const vertex = pipeline.getShaderDescription('vertex');
    vertex.addOutput('vec2<f32>', 'tcoordVS');
    vertex.addOutput('vec4<f32>', 'viewZ', 'flat');
    vertex.addOutput('vec4<f32>', 'viewW', 'flat');
    vertex.setCode(
      vtkWebGPUShaderCache.substitute(vertex.getCode(), '//VTK::TCoord::Impl', [
        vertexViewRows,
      ]).result
    );
    pipeline
      .getShaderDescription('fragment')
      .addBuiltinInput('vec4<f32>', '@builtin(position) fragPos');
  });
  return { device, encoder, quad, uniforms };
}

function vtkWebGPUEDLPass(publicAPI, model) {
  model.classHierarchy.push('vtkWebGPUEDLPass');

  let resources;
  let reportedSamples;

  publicAPI.traverse = (rendererNode, renderNode, gpuViews) => {
    if (model.deleted || model.strength === 0) {
      return;
    }
    const sampleCount = renderNode.getMultiSample();
    if (sampleCount > 1) {
      if (reportedSamples !== sampleCount) {
        reportedSamples = sampleCount;
        vtkErrorMacro(`EDL requires single-sample depth. Got ${sampleCount}.`);
      }
      return;
    }
    reportedSamples = undefined;

    const gpuDevice = renderNode.getDevice();
    if (resources?.device !== gpuDevice) {
      publicAPI.releaseGraphicsResources();
      resources = createResources(gpuDevice);
    }
    const { encoder, quad, uniforms } = resources;
    if (quad.getTextureViews()[0] !== gpuViews.depthTextureView) {
      quad.setTextureViews([gpuViews.depthTextureView]);
    }
    uniforms.setValue('responseScale', DEPTH_SCALE * model.strength);
    uniforms.setValue('radius', model.radius);
    uniforms.setValue('neighbourCount', model.neighbourCount);
    uniforms.sendIfNeeded(gpuDevice);

    encoder.setColorTextureView(0, gpuViews.colorAttachmentTextureView);
    encoder.attachTextureViews();
    encoder.begin(renderNode.getCommandEncoder());
    rendererNode.scissorAndViewport(encoder);
    quad.setWebGPURenderer(rendererNode);
    quad.prepareAndDraw(encoder);
    encoder.end();
  };

  publicAPI.setNeighbourCount = (count) => {
    if (count !== 4 && count !== 8) {
      vtkErrorMacro(`EDL needs 4 or 8 neighbours. Got ${count}.`);
      return false;
    }
    if (count === model.neighbourCount) {
      return false;
    }
    model.neighbourCount = count;
    publicAPI.modified();
    return true;
  };

  publicAPI.releaseGraphicsResources = () => {
    resources?.quad.releaseGraphicsResources();
    resources = null;
  };
  publicAPI.delete = macro.chain(
    publicAPI.releaseGraphicsResources,
    publicAPI.delete
  );
}

const DEFAULT_VALUES = {
  strength: 1,
  radius: 1,
  neighbourCount: 8,
};

export function extend(publicAPI, model, initialValues = {}) {
  Object.assign(model, DEFAULT_VALUES, initialValues);

  vtkRenderPass.extend(publicAPI, model, initialValues);

  macro.setGet(publicAPI, model, ['strength', 'radius']);
  macro.get(publicAPI, model, ['neighbourCount']);

  vtkWebGPUEDLPass(publicAPI, model);

  const { neighbourCount } = model;
  model.neighbourCount = DEFAULT_VALUES.neighbourCount;
  publicAPI.setNeighbourCount(neighbourCount);
}

export const newInstance = macro.newInstance(extend, 'vtkWebGPUEDLPass');

export default { newInstance, extend };
