import vtkWebGPURenderEncoder from 'vtk.js/Sources/Rendering/WebGPU/RenderEncoder';
import vtkWebGPUFullScreenQuad from 'vtk.js/Sources/Rendering/WebGPU/FullScreenQuad';
import vtkWebGPUShaderCache from 'vtk.js/Sources/Rendering/WebGPU/ShaderCache';
import vtkWebGPUTexture from 'vtk.js/Sources/Rendering/WebGPU/Texture';

// Additional bindings apply only to Gaussian mappers drawn by this MRT pass.
export const surfaceBindings = new WeakMap();

export function replaceSurfaceColor(pipeline, splitGaussian) {
  const fragment = pipeline.getShaderDescription('fragment');
  fragment.addOutput('vec4<f32>', 'sceneColor');
  fragment.addOutput('vec4<f32>', 'frontColor');
  if (splitGaussian) {
    fragment.addBuiltinInput('vec4<f32>', '@builtin(position) fragPos');
  }
  const classify = splitGaussian
    ? [
        'let pixel = vec2i(input.fragPos.xy);',
        'let inFront = textureLoad(surfaceCoverage, pixel, 0).r != 0.0 &&',
        '    input.fragPos.z >= textureLoad(surfaceDepth, pixel, 0);',
      ]
    : ['let inFront = false;'];
  fragment.setCode(
    vtkWebGPUShaderCache.substitute(
      fragment.getCode(),
      '//VTK::RenderEncoder::Impl',
      [
        ...classify,
        'output.sceneColor = select(computedColor, vec4f(0), inFront);',
        'output.frontColor = select(vec4f(0), computedColor, inFront);',
      ]
    ).result
  );
}

function foregroundQuad(device, view, colorFormat) {
  const quad = {};
  vtkWebGPUFullScreenQuad.extend(quad, {});
  quad.setDevice(device);
  quad.setPipelineHash('surface-foreground-over');
  quad.setTextureViews([view]);
  quad.setFragmentShaderTemplate(`
//VTK::Mapper::Dec
//VTK::TCoord::Dec
//VTK::RenderEncoder::Dec
//VTK::IOStructs::Dec
@fragment fn main(
//VTK::IOStructs::Input
)
//VTK::IOStructs::Output
{
  var output: fragmentOutput;
  let computedColor = textureLoad(surfaceForeground, vec2i(input.fragPos.xy), 0);
  if (computedColor.a == 0.0) { discard; }
  //VTK::RenderEncoder::Impl
  return output;
}`);
  quad.getShaderReplacements().set('replaceShaderTCoord', (hash, pipeline) => {
    pipeline.getShaderDescription('vertex').addOutput('vec2<f32>', 'tcoordVS');
    pipeline
      .getShaderDescription('fragment')
      .addBuiltinInput('vec4<f32>', '@builtin(position) fragPos');
  });
  // Front RGB was premultiplied as the sorted splats blended over transparent.
  const over = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' };
  quad.getPipelineSettings = () => ({
    depthStencil: { depthCompare: 'always' },
    fragment: {
      targets: [{ format: colorFormat, blend: { color: over, alpha: over } }],
    },
  });
  return quad;
}

export function createSurfaceDepth(device, sceneDepth, colorFormat) {
  const width = sceneDepth.getWidth();
  const height = sceneDepth.getHeight();
  const format = sceneDepth.getFormat();
  const coverage = vtkWebGPUTexture.newInstance({ label: 'surface coverage' });
  const depth = vtkWebGPUTexture.newInstance({ label: 'surface depth' });
  const foreground = vtkWebGPUTexture.newInstance({
    label: 'Gaussian foreground',
  });
  const usage =
    GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
  coverage.create(device, { width, height, format: 'r8unorm', usage });
  depth.create(device, {
    width,
    height,
    format,
    usage: usage | GPUTextureUsage.COPY_DST,
  });
  foreground.create(device, { width, height, format: 'rgba16float', usage });
  const coverageView = coverage.createView('surfaceCoverage');
  const depthView = depth.createView('surfaceDepth');
  const foregroundView = foreground.createView('surfaceForeground');
  const quad = foregroundQuad(device, foregroundView, colorFormat);

  const mask = vtkWebGPURenderEncoder.newInstance({
    label: 'projected surface depth',
  });
  mask.setPipelineHash(`projected-surface-depth:${format}`);
  mask.setPipelineSettings({
    primitive: { cullMode: 'none' },
    depthStencil: {
      format,
      depthWriteEnabled: true,
      depthCompare: 'greater-equal',
    },
    fragment: { targets: [{ format: 'r8unorm' }] },
  });
  mask.setReplaceShaderCodeFunction((pipeline) => {
    const fragment = pipeline.getShaderDescription('fragment');
    fragment.addOutput('vec4<f32>', 'outColor');
    fragment.setCode(
      vtkWebGPUShaderCache.substitute(
        fragment.getCode(),
        '//VTK::RenderEncoder::Impl',
        'output.outColor = vec4f(1.0);'
      ).result
    );
  });
  mask.setColorTextureView(0, coverageView);
  mask.setDepthTextureView(depthView);
  mask.attachTextureViews();
  const description = mask.getDescription();
  description.colorAttachments[0].loadOp = 'clear';
  description.colorAttachments[0].clearValue = [0, 0, 0, 0];
  description.depthStencilAttachment.depthLoadOp = 'load';

  const mrt = vtkWebGPURenderEncoder.newInstance({
    label: 'Gaussian surface MRT',
    preserveDrawOrder: true,
  });
  mrt.setPipelineHash(`surface-mrt:${colorFormat}:${format}`);
  // General translucent draws retain renderer order in scene color. Only
  // GPU-sorted Gaussian mappers divert covered foreground fragments.
  mrt.setReplaceShaderCodeFunction((pipeline) =>
    replaceSurfaceColor(pipeline, false)
  );
  const blend = {
    color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
    alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
  };
  mrt.setPipelineSettings({
    primitive: { cullMode: 'none' },
    depthStencil: {
      format,
      depthWriteEnabled: false,
      depthCompare: 'greater-equal',
    },
    fragment: {
      targets: [
        { format: colorFormat, blend },
        { format: 'rgba16float', blend },
      ],
    },
  });
  mrt.setColorTextureView(1, foregroundView);
  mrt.getDescription().depthStencilAttachment.depthLoadOp = 'load';
  surfaceBindings.set(mrt, { depthView, coverageView });

  return {
    device,
    width,
    height,
    format,
    colorFormat,
    render(pass, renNode, viewNode, surface, scene, encoder) {
      // Apply the projected shader's actual depth and coverage over the same
      // opaque occluders. Keep shared depth intact for picking and later layers.
      viewNode
        .getCommandEncoder()
        .copyTextureToTexture(
          { texture: scene.getHandle() },
          { texture: depth.getHandle() },
          [width, height, 1]
        );
      renNode.setRenderEncoder(mask);
      renNode.translucentPass(true);
      surface.traverse(pass);
      renNode.translucentPass(false);

      const mainDepth = encoder.getDepthTextureView();
      mrt.setDepthTextureView(mainDepth);
      mrt.setColorTextureView(0, encoder.getColorTextureViews()[0]);
      mrt.attachTextureViews();
      Object.assign(mrt.getDescription().colorAttachments[1], {
        loadOp: 'clear',
        clearValue: [0, 0, 0, 0],
        storeOp: 'store',
      });
      renNode.setRenderEncoder(mrt);
      renNode.translucentPass(true);
      for (const child of renNode.getChildren()) {
        if (child !== surface) child.traverse(pass);
      }
      renNode.translucentPass(false);

      // Draw the original projected shader against the closest covered drape
      // depth. This prevents farther relief folds blending a second time.
      encoder.setDepthTextureView(depthView);
      encoder.attachTextureViews();
      renNode.setRenderEncoder(encoder);
      try {
        renNode.translucentPass(true);
        surface.traverse(pass);
        quad.prepareToDraw(encoder);
        quad.registerDrawCallback(encoder);
        renNode.translucentPass(false);
      } finally {
        encoder.setDepthTextureView(mainDepth);
        encoder.attachTextureViews();
      }
    },
    release() {
      surfaceBindings.delete(mrt);
      quad.releaseGraphicsResources();
      quad.delete();
      mrt.delete();
      mask.delete();
      coverageView.delete();
      depthView.delete();
      foregroundView.delete();
      coverage.destroy();
      depth.destroy();
      foreground.destroy();
      coverage.delete();
      depth.delete();
      foreground.delete();
    },
  };
}
