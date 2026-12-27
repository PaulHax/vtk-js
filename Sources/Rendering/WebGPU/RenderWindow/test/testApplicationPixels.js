import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 64;
const RED = [255, 0, 0, 255];
const GREEN = [0, 255, 0, 255];
const BLUE = [0, 0, 255, 255];

// The alpha mode of a property that blends
const BLEND = 2;

const nextTask = () =>
  new Promise((resolve) => {
    setTimeout(resolve);
  });

// A red square in the middle of a blue view
async function createScene(gc) {
  const source = gc.registerResource(
    vtkPlaneSource.newInstance({
      origin: [-0.5, -0.5, 0],
      point1: [0.5, -0.5, 0],
      point2: [-0.5, 0.5, 0],
    })
  );
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(source.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  actor.getProperty().setColor(1, 0, 0);

  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(
    vtkRenderer.newInstance({ background: [0, 0, 1] })
  );
  renderWindow.addRenderer(renderer);
  renderer.addActor(actor);
  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(1);
  camera.setPosition(0, 0, 4);
  camera.setFocalPoint(0, 0, 0);
  camera.setClippingRange(1, 8);
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);
  await new Promise((resolve) => {
    view.onInitialized(resolve);
    view.initialize();
  });
  return { renderWindow, renderer, view, actor };
}

// The colors in the middle and in a corner
function colorsOf({ width, height, data }) {
  const colorAt = (x, y) =>
    Array.from(data.subarray(4 * (y * width + x), 4 * (y * width + x + 1)));
  return {
    middle: colorAt(width / 2, height / 2),
    corner: colorAt(2, 2),
  };
}

async function readPixels({ view }) {
  const { width, height, colorValues } = await view.getPixelsAsync();
  return colorsOf({ width, height, data: colorValues });
}

async function capture({ view, renderWindow }) {
  const image = view.captureNextImage();
  renderWindow.render();
  return colorsOf(await testUtils.getImageDataFromURI(await image));
}

const test = (name, run) =>
  it.skipIf(!__VTK_TEST_WEBGPU__)(name, async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      await run(await createScene(gc));
    } finally {
      gc.releaseResources();
    }
  });

test('WebGPU pixels read in a later task are those of the last frame', async (scene) => {
  scene.renderWindow.render();
  await nextTask();
  scene.actor.getProperty().setColor(0, 1, 0);
  expect(await readPixels(scene)).toEqual({ middle: RED, corner: BLUE });
  scene.renderWindow.render();
  expect(await readPixels(scene)).toEqual({ middle: GREEN, corner: BLUE });
});

test('WebGPU pixels stay those of the last picture when no renderer draws', async (scene) => {
  scene.renderWindow.render();
  scene.renderer.setDraw(false);
  scene.renderWindow.render();
  expect(await readPixels(scene)).toEqual({ middle: RED, corner: BLUE });
  await nextTask();
  expect(await readPixels(scene)).toEqual({ middle: RED, corner: BLUE });
});

test('WebGPU pixels have premultiplied colors', async (scene) => {
  scene.renderer.setPreserveColorBuffer(true);
  scene.actor.getProperty().setOpacity(0.5);
  scene.actor.getProperty().setAlphaMode(BLEND);
  scene.renderWindow.render();
  const { middle, corner } = await readPixels(scene);
  const [red, green, blue, alpha] = middle;
  expect(Math.abs(alpha - 128)).toBeLessThanOrEqual(1);
  expect(Math.abs(red - alpha)).toBeLessThanOrEqual(1);
  expect([green, blue]).toEqual([0, 0]);
  expect(corner).toEqual([0, 0, 0, 0]);
});

test('WebGPU pixels and captures show the image of a pass that keeps it off the canvas', async (scene) => {
  const [forwardPass] = scene.view.getRenderPasses();
  const offScreenPass = {
    getCaptureDelegateOutput: () => true,
    getOpaquePass: () => forwardPass.getOpaquePass(),
    traverse: (viewNode) => forwardPass.traverse(viewNode, offScreenPass),
  };
  scene.view.setRenderPasses([offScreenPass]);
  scene.renderWindow.render();
  expect(await readPixels(scene)).toEqual({ middle: RED, corner: BLUE });
  expect(await capture(scene)).toEqual({ middle: RED, corner: BLUE });
});

test('WebGPU pixels and captures work on a canvas that an application configures', async (scene) => {
  const { view, renderWindow } = scene;
  renderWindow.render();
  view.getContext().configure({
    device: view.getDevice().getHandle(),
    format: view.getPresentationFormat(),
    alphaMode: 'opaque',
  });
  renderWindow.render();
  expect(await readPixels(scene)).toEqual({ middle: RED, corner: BLUE });
  expect(await capture(scene)).toEqual({ middle: RED, corner: BLUE });
});

test('a listener of WebGPU images can read the pixels without causing another image', async (scene) => {
  const { view, renderWindow } = scene;
  view.setNotifyStartCaptureImage(true);
  const images = [];
  const reads = [];
  const imageReady = new Promise((resolve) => {
    view.onImageReady((image) => {
      images.push(image);
      reads.push(readPixels(scene));
      resolve();
    });
  });
  renderWindow.render();
  await imageReady;
  await reads[0];
  // An image of a second frame would be ready before a capture of a third one.
  view.setNotifyStartCaptureImage(false);
  await capture(scene);
  expect(images.length).toBe(2);
  const colors = { middle: RED, corner: BLUE };
  expect(await Promise.all(reads)).toEqual([colors, colors]);
});
