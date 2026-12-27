import { expect, it, vi } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/All';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import vtkWebGPUFullScreenQuad from 'vtk.js/Sources/Rendering/WebGPU/FullScreenQuad';
import vtkWebGPURenderEncoder from 'vtk.js/Sources/Rendering/WebGPU/RenderEncoder';
import vtkWebGPUTextureView from 'vtk.js/Sources/Rendering/WebGPU/TextureView';
import vtkWebGPUUniformBuffer from 'vtk.js/Sources/Rendering/WebGPU/UniformBuffer';
import testUtils, { pixelAt } from 'vtk.js/Sources/Testing/testUtils';

const THIRD = 16;
const SIZE = 3 * THIRD;
const RED = [255, 0, 0, 255];
const GREEN = [0, 255, 0, 255];

const COLOR_TEMPLATE = `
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
  var computedColor: vec4<f32> = colorUBO.Color;
  //VTK::RenderEncoder::Impl
  return output;
}
`;

function createUniforms(device, color) {
  const uniforms = vtkWebGPUUniformBuffer.newInstance({ label: 'colorUBO' });
  uniforms.addEntry('Color', 'vec4<f32>');
  uniforms.setArray(
    'Color',
    color.map((value) => value / 255)
  );
  uniforms.sendIfNeeded(device);
  return uniforms;
}

// A pass of an application that draws quads onto the canvas. Its draw callback
// covers the left, the middle and the right third of the canvas.
function createQuadPass(createDrawCallback) {
  const encoder = vtkWebGPURenderEncoder.newInstance({ label: 'quads' });
  const canvasView = vtkWebGPUTextureView.newInstance();
  encoder.setColorTextureView(0, canvasView);
  return {
    traverse: (viewNode) => {
      const device = viewNode.getDevice();
      const format = viewNode.getPresentationFormat();
      canvasView.createFromTextureHandle(viewNode.getCurrentTexture(), {
        depth: 1,
        format,
      });
      encoder.setDescription({
        colorAttachments: [{ view: null, loadOp: 'load', storeOp: 'store' }],
      });
      encoder.setPipelineHash('quads');
      encoder.setPipelineSettings({
        primitive: { cullMode: 'none' },
        fragment: { targets: [{ format }] },
      });
      encoder.attachTextureViews();
      encoder.begin(viewNode.getCommandEncoder());

      const [red, green] = [RED, GREEN].map((color) =>
        createUniforms(device, color)
      );
      const quad = vtkWebGPUFullScreenQuad.newInstance();
      quad.setDevice(device);
      quad.setPipelineHash('quad');
      quad.setUBO(red);
      quad.setFragmentShaderTemplate(COLOR_TEMPLATE);
      quad.prepareToDraw(encoder);
      encoder.registerDrawCallback(
        quad.getPipeline(),
        createDrawCallback({ device, encoder, quad, red, green })
      );
      encoder.end();
    },
  };
}

const drawThirds = (handle, draws) =>
  draws.forEach((draw, i) => {
    handle.setScissorRect(i * THIRD, 0, THIRD, SIZE);
    draw();
  });

const drawWithOwnBindGroup = (handle, { device, encoder, quad, green }) => {
  const pipeline = quad.getPipeline();
  const index = pipeline.getBindGroupLayoutIndex('mapperBG');
  const bindGroup = device.getHandle().createBindGroup({
    layout: pipeline.getBindGroupLayout(index),
    entries: [{ binding: 0, ...green.getBindGroupEntry() }],
  });
  drawThirds(handle, [
    () => quad.draw(encoder),
    () => {
      handle.setBindGroup(index, bindGroup);
      encoder.draw(6, 1, 0, 0);
    },
    () => quad.draw(encoder),
  ]);
};

async function createView(gc, renderPasses) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  renderWindow.addRenderer(gc.registerResource(vtkRenderer.newInstance()));
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);
  view.setRenderPasses([
    gc.registerResource(vtkWebGPUForwardPass.newInstance()),
    ...renderPasses,
  ]);
  await new Promise((resolve) => {
    view.onInitialized(resolve);
    view.initialize();
  });
  renderWindow.render();
  return view;
}

it.skipIf(!__VTK_TEST_WEBGPU__).for([
  [
    'changes the uniform buffer of a mapper between draws',
    ({ encoder, quad, red, green }) =>
      () =>
        drawThirds(
          encoder.getHandle(),
          [red, green, red].map((uniforms) => () => {
            quad.setUBO(uniforms);
            quad.updateBindings();
            quad.draw(encoder);
          })
        ),
  ],
  [
    'sets a bind group on the pass handle',
    (scene) => () => drawWithOwnBindGroup(scene.encoder.getHandle(), scene),
  ],
  [
    'sets a bind group on a pass handle that it got before the draws',
    (scene) => {
      const handle = scene.encoder.getHandle();
      return () => drawWithOwnBindGroup(handle, scene);
    },
  ],
])(
  'WebGPU mappers draw with their own bind groups after an application %s',
  async ([, createDrawCallback]) => {
    const gc = testUtils.createGarbageCollector();
    const view = await createView(gc, [createQuadPass(createDrawCallback)]);
    const copy = document.createElement('canvas').getContext('2d');
    copy.drawImage(view.getCanvas(), 0, 0);
    const image = copy.getImageData(0, 0, SIZE, SIZE);
    const thirds = [0, 1, 2].map((i) =>
      pixelAt(image, (i + 0.5) * THIRD, SIZE / 2)
    );
    expect(thirds).toEqual([RED, GREEN, RED]);
    gc.releaseResources();
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU renderers set their viewport on a pass that an application began',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const view = await createView(gc, []);
    const pass = { setViewport: vi.fn(), setScissorRect: vi.fn() };
    view.getChildren()[0].scissorAndViewport({ getHandle: () => pass });
    const area = [0, 0, SIZE, SIZE];
    expect(pass.setViewport).toHaveBeenCalledExactlyOnceWith(...area, 0, 1);
    expect(pass.setScissorRect).toHaveBeenCalledExactlyOnceWith(...area);
    gc.releaseResources();
  }
);
