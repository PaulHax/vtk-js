import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import * as macro from 'vtk.js/Sources/macros';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import vtkWebGPUOpaquePass from 'vtk.js/Sources/Rendering/WebGPU/OpaquePass';
import vtkWebGPURenderEncoder from 'vtk.js/Sources/Rendering/WebGPU/RenderEncoder';
import vtkWebGPUShaderCache from 'vtk.js/Sources/Rendering/WebGPU/ShaderCache';
import vtkWebGPUTexture from 'vtk.js/Sources/Rendering/WebGPU/Texture';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 64;
const TRANSPARENT = [0, 0, 0, 0];
const RED = [255, 0, 0, 255];
const GREEN = [0, 255, 0, 255];
const BLUE = [0, 0, 255, 255];
const YELLOW = [255, 255, 0, 255];
const CYAN = [0, 255, 255, 255];

const webgpuIt = it.skipIf(!__VTK_TEST_WEBGPU__);

// A class of an application: one of the toolkit with some methods replaced
const extendClass = (toolkitClass, replaceMethods) =>
  macro.newInstance((publicAPI, model, initialValues) => {
    toolkitClass.extend(publicAPI, model, initialValues);
    replaceMethods(publicAPI, model);
  });

// The view shows x and y from -1 to 1.
function addRenderer(gc, renderWindow, options) {
  const renderer = gc.registerResource(vtkRenderer.newInstance(options));
  renderWindow.addRenderer(renderer);
  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(1);
  camera.setPosition(0, 0, 4);
  camera.setFocalPoint(0, 0, 0);
  camera.setClippingRange(1, 8);
  return renderer;
}

function addSquare(gc, renderer, x, color) {
  const source = gc.registerResource(
    vtkPlaneSource.newInstance({
      origin: [-0.25, -0.25, 0],
      point1: [0.25, -0.25, 0],
      point2: [-0.25, 0.25, 0],
    })
  );
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(source.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.setPosition(x, 0, 0);
  actor.getProperty().setLighting(false);
  actor.getProperty().setColor(...color.slice(0, 3).map((c) => c / 255));
  renderer.addActor(actor);
  return actor;
}

// A blue renderer with a red square on the left, and above it one with a yellow
// square on the right
async function createScene(gc, { forwardPass } = {}) {
  const renderWindow = gc.registerResource(
    vtkRenderWindow.newInstance({ numberOfLayers: 2 })
  );
  const base = addRenderer(gc, renderWindow, { background: [0, 0, 1] });
  const square = addSquare(gc, base, -0.5, RED);
  const overlay = addRenderer(gc, renderWindow, {
    layer: 1,
    preserveColorBuffer: true,
  });
  addSquare(gc, overlay, 0.5, YELLOW);
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);
  if (forwardPass) {
    view.setRenderPasses([gc.registerResource(forwardPass)]);
  }
  await new Promise((resolve) => {
    view.onInitialized(resolve);
    view.initialize();
  });
  return { renderWindow, view, base, square, overlay };
}

// Renders a frame. A canvas can be read only in the task that rendered it.
// Returns the colors at the left square, the right one and beside both.
function show({ renderWindow, view }) {
  renderWindow.render();
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const context = canvas.getContext('2d');
  context.drawImage(view.getCanvas(), 0, 0);
  const colorAt = (x, y) => Array.from(context.getImageData(x, y, 1, 1).data);
  return {
    left: colorAt(SIZE / 4, SIZE / 2),
    right: colorAt((3 * SIZE) / 4, SIZE / 2),
    beside: colorAt(SIZE / 2, 4),
  };
}

const test = (name, run) =>
  webgpuIt(name, async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      await run(gc);
    } finally {
      gc.releaseResources();
    }
  });

test('a final pass of an application can draw with the encoder and the quad of the forward pass', async (gc) => {
  const newForwardPass = extendClass(
    vtkWebGPUForwardPass,
    (publicAPI, model) => {
      publicAPI.finalPass = (viewNode, renNode) => {
        if (!model._finalBlitEncoder) {
          publicAPI.createFinalBlitEncoder(viewNode);
        }
        model._finalBlitOutputTextureView.createFromTextureHandle(
          viewNode.getCurrentTexture(),
          { depth: 1, format: viewNode.getPresentationFormat() }
        );
        model._finalBlitEncoder.attachTextureViews();
        model._finalBlitEncoder.begin(viewNode.getCommandEncoder());
        renNode.scissorAndViewport(model._finalBlitEncoder);
        model._fullScreenQuad.prepareAndDraw(model._finalBlitEncoder);
        model._finalBlitEncoder.end();
      };
    }
  );
  const scene = await createScene(gc, { forwardPass: newForwardPass() });
  const expected = { left: RED, right: YELLOW, beside: BLUE };
  expect(show(scene)).toEqual(expected);
  expect(show(scene)).toEqual(expected);
});

test('a final pass of an application is called after every renderer', async (gc) => {
  const calls = [];
  const newForwardPass = extendClass(vtkWebGPUForwardPass, (publicAPI) => {
    const { finalPass } = publicAPI;
    publicAPI.finalPass = (viewNode, renNode) => {
      finalPass(viewNode, renNode);
      calls.push(renNode.getRenderable());
    };
  });
  const scene = await createScene(gc, { forwardPass: newForwardPass() });
  expect(show(scene)).toEqual({ left: RED, right: YELLOW, beside: BLUE });
  expect(calls).toEqual([scene.base, scene.overlay]);
});

const INVERTING_TEMPLATE = `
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
  let color = textureLoad(
    opaquePassColorTexture, vec2<i32>(input.fragPos.xy), 0);
  var computedColor = vec4<f32>(1.0 - color.rgb, 1.0);
  //VTK::RenderEncoder::Impl
  return output;
}
`;

function createGreenTexture(viewNode) {
  const device = viewNode.getDevice();
  const texture = vtkWebGPUTexture.newInstance({ label: 'own' });
  texture.create(device, {
    width: SIZE,
    height: SIZE,
    format: 'rgba16float',
    // eslint-disable-next-line no-undef, no-bitwise
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
  const commands = device.getHandle().createCommandEncoder();
  commands
    .beginRenderPass({
      colorAttachments: [
        {
          view: texture.getHandle().createView(),
          clearValue: [0, 1, 0, 1],
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    })
    .end();
  device.getHandle().queue.submit([commands.finish()]);
  return texture;
}

[
  [
    'shader',
    (model) => {
      model._fullScreenQuad.setPipelineHash('inverted');
      model._fullScreenQuad.setFragmentShaderTemplate(INVERTING_TEMPLATE);
    },
    { left: CYAN, right: BLUE, beside: YELLOW },
  ],
  [
    'pipeline settings',
    (model, viewNode) => {
      const format = viewNode.getPresentationFormat();
      // eslint-disable-next-line no-undef, no-bitwise
      const writeMask = GPUColorWrite.GREEN | GPUColorWrite.ALPHA;
      model._finalBlitEncoder.setPipelineHash('green');
      model._finalBlitEncoder.setPipelineSettings({
        primitive: { cullMode: 'none' },
        fragment: { targets: [{ format, writeMask }] },
      });
    },
    { left: [0, 0, 0, 255], right: GREEN, beside: [0, 0, 0, 255] },
  ],
  [
    'write mask',
    (model) => {
      const settings = model._finalBlitEncoder.getPipelineSettings();
      // eslint-disable-next-line no-undef, no-bitwise
      const writeMask = GPUColorWrite.GREEN | GPUColorWrite.ALPHA;
      settings.fragment.targets[0].writeMask = writeMask;
      model._finalBlitEncoder.setPipelineSettings(settings);
    },
    { left: [0, 0, 0, 255], right: GREEN, beside: [0, 0, 0, 255] },
  ],
  [
    'shader function',
    (model) => {
      const tag = '//VTK::RenderEncoder::Impl';
      model._finalBlitEncoder.setPipelineHash('swapped');
      model._finalBlitEncoder.setReplaceShaderCodeFunction((pipeline) => {
        const description = pipeline.getShaderDescription('fragment');
        description.addOutput('vec4<f32>', 'outColor');
        description.setCode(
          vtkWebGPUShaderCache.substitute(description.getCode(), tag, [
            'output.outColor = computedColor.bgra;',
          ]).result
        );
      });
    },
    { left: BLUE, right: CYAN, beside: RED },
  ],
  [
    'texture',
    (model, viewNode) => {
      model._fullScreenQuad.setTextureViews([
        createGreenTexture(viewNode).createView('opaquePassColorTexture'),
      ]);
    },
    { left: GREEN, right: GREEN, beside: GREEN },
  ],
].forEach(([part, change, expected]) =>
  test(`an application can give the final blit its own ${part}`, async (gc) => {
    const newForwardPass = extendClass(
      vtkWebGPUForwardPass,
      (publicAPI, model) => {
        const { createFinalBlitEncoder } = publicAPI;
        publicAPI.createFinalBlitEncoder = (viewNode) => {
          createFinalBlitEncoder(viewNode);
          change(model, viewNode);
        };
      }
    );
    const scene = await createScene(gc, { forwardPass: newForwardPass() });
    expect(show(scene)).toEqual(expected);
    expect(show(scene)).toEqual(expected);
  })
);

test('an application can make the final blit again between two frames', async (gc) => {
  const forwardPass = vtkWebGPUForwardPass.newInstance();
  const scene = await createScene(gc, { forwardPass });
  show(scene);
  await new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
  forwardPass.createFinalBlitEncoder(scene.view);
  scene.base.setBackground(0, 1, 0);
  expect(show(scene)).toEqual({ left: RED, right: YELLOW, beside: GREEN });
});

// An opaque pass with a render encoder of the application
const createOpaquePass = (gc, createEncoder) =>
  gc.registerResource(
    extendClass(vtkWebGPUOpaquePass, (publicAPI, model) => {
      const { createRenderEncoder } = publicAPI;
      publicAPI.createRenderEncoder = (sampleCount) => {
        createRenderEncoder(sampleCount);
        model.renderEncoder = createEncoder(model.renderEncoder);
      };
    })()
  );

test('an opaque pass of an application can clear its texture for every renderer', async (gc) => {
  const newEncoder = extendClass(vtkWebGPURenderEncoder, (publicAPI) => {
    const { begin } = publicAPI;
    publicAPI.begin = (commandEncoder) => {
      const [colorAttachment] = publicAPI.getDescription().colorAttachments;
      colorAttachment.loadOp = 'clear';
      begin(commandEncoder);
    };
  });
  const opaquePass = createOpaquePass(gc, (encoder) =>
    newEncoder({
      pipelineHash: encoder.getPipelineHash(),
      label: encoder.getLabel(),
    })
  );
  const forwardPass = vtkWebGPUForwardPass.newInstance();
  forwardPass.setOpaquePass(opaquePass);
  const scene = await createScene(gc, { forwardPass });
  const expected = { left: RED, right: YELLOW, beside: BLUE };
  expect(show(scene)).toEqual(expected);
  expect(show(scene)).toEqual(expected);
});

test('an opaque pass of an application can start every renderer with a color', async (gc) => {
  const opaquePass = createOpaquePass(gc, (encoder) => {
    const [colorAttachment] = encoder.getDescription().colorAttachments;
    colorAttachment.loadOp = 'clear';
    colorAttachment.clearValue = [0, 1, 0, 1];
    return encoder;
  });
  const forwardPass = vtkWebGPUForwardPass.newInstance();
  forwardPass.setOpaquePass(opaquePass);
  const scene = await createScene(gc, { forwardPass });
  // The color of the upper renderer covers the one below.
  const expected = { left: GREEN, right: YELLOW, beside: GREEN };
  expect(show(scene)).toEqual(expected);
  expect(show(scene)).toEqual(expected);
});

test('a pass of an application can draw on the canvas before the forward pass', async (gc) => {
  const scene = await createScene(gc);
  scene.base.setPreserveColorBuffer(true);
  expect(show(scene).beside).toEqual(TRANSPARENT);
  const fillsGreen = {
    traverse: (viewNode) => {
      const device = viewNode.getDevice().getHandle();
      const encoder = device.createCommandEncoder();
      const colorAttachment = {
        view: viewNode.getCurrentTexture().createView(),
        clearValue: [0, 1, 0, 1],
        loadOp: 'clear',
        storeOp: 'store',
      };
      encoder.beginRenderPass({ colorAttachments: [colorAttachment] }).end();
      device.queue.submit([encoder.finish()]);
    },
  };
  scene.view.setRenderPasses([fillsGreen, ...scene.view.getRenderPasses()]);
  const expected = { left: RED, right: YELLOW, beside: GREEN };
  expect(show(scene)).toEqual(expected);
  expect(show(scene)).toEqual(expected);
});

[
  [
    'a renderer that preserves the color buffer',
    ({ base }) => base.setPreserveColorBuffer(true),
  ],
  [
    'a renderer whose view node draws no background',
    ({ base, view }) => view.getViewNodeFor(base).setSuppressClear(true),
  ],
].forEach(([name, keepLastFrame]) =>
  test(`${name} draws on the last frame`, async (gc) => {
    const scene = await createScene(gc);
    scene.overlay.setDraw(false);
    expect(show(scene)).toEqual({ left: RED, right: BLUE, beside: BLUE });
    keepLastFrame(scene);
    scene.square.setPosition(0.5, 0, 0);
    expect(show(scene)).toEqual({ left: RED, right: RED, beside: BLUE });
  })
);

test('an overlay drawn alone shows the last picture of the renderer below', async (gc) => {
  const scene = await createScene(gc);
  show(scene);
  scene.base.setDraw(false);
  scene.square.setPosition(0, 0, 0);
  expect(show(scene)).toEqual({ left: RED, right: YELLOW, beside: BLUE });
});
