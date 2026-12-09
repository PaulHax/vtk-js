import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/All';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import { createWebGPUView } from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const WIDTH = 120;
const HEIGHT = 90;
const TRANSPARENT = [0, 0, 0, 0];

async function createScene(gc) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const view = await createWebGPUView(gc, renderWindow, WIDTH);
  view.setSize(WIDTH, HEIGHT);
  const forwardPass = gc.registerResource(vtkWebGPUForwardPass.newInstance());
  view.setRenderPasses([forwardPass]);
  return { renderWindow, view, forwardPass };
}

function addRenderer(gc, { renderWindow }, viewport, background) {
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderer.setViewport(...viewport);
  renderer.setBackground(...background);
  renderWindow.addRenderer(renderer);
  // One world unit is one canvas pixel, with the origin at the viewport
  // center.
  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(((viewport[3] - viewport[1]) * HEIGHT) / 2);
  camera.setFocalPoint(0, 0, 0);
  camera.setPosition(0, 0, 100);
  camera.setClippingRange(1, 200);
  return renderer;
}

// An unlit square of the given half size around the viewport center.
function addSquare(gc, renderer, half, z, color) {
  const source = gc.registerResource(
    vtkPlaneSource.newInstance({
      origin: [-half, -half, z],
      point1: [half, -half, z],
      point2: [-half, half, z],
    })
  );
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(source.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  actor.getProperty().setColor(...color);
  renderer.addActor(actor);
  return actor;
}

// What the canvas shows after the last render. A WebGPU canvas can be read
// only in the task that rendered it.
function readCanvas({ view }) {
  const canvas = view.getCanvas();
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  const context = copy.getContext('2d');
  context.drawImage(canvas, 0, 0);
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

// Renders a frame and returns the canvas image.
function show(scene) {
  scene.renderWindow.render();
  return readCanvas(scene);
}

// RGBA at canvas pixel coordinates, rows counted from the top.
function rgbaAt({ data, width }, x, y) {
  const i = (y * width + x) * 4;
  return Array.from(data.subarray(i, i + 4));
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'a frame starts from a cleared canvas, so a second render in the same task leaves nothing of the first outside its viewport',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      const renderer = addRenderer(gc, scene, [0, 0, 1, 1], [1, 0, 0]);
      addSquare(gc, renderer, 10, 0, [0, 1, 0]);
      const first = show(scene);
      expect(rgbaAt(first, 2, 2)).toEqual([255, 0, 0, 255]);

      renderer.setViewport(0.25, 0.25, 0.75, 0.75);
      renderer.setBackground(0, 0, 1);
      renderer.getActiveCamera().setParallelScale(HEIGHT / 4);
      // The same task: the canvas texture is the one the first render drew.
      const second = show(scene);
      [
        [2, 2],
        [WIDTH - 3, 2],
        [2, HEIGHT - 3],
        [WIDTH - 3, HEIGHT - 3],
        [WIDTH / 2, 5],
      ].forEach(([x, y]) => expect(rgbaAt(second, x, y)).toEqual(TRANSPARENT));
      expect(rgbaAt(second, 34, 50)).toEqual([0, 0, 255, 255]);
      expect(rgbaAt(second, WIDTH / 2, HEIGHT / 2)).toEqual([0, 255, 0, 255]);
    } finally {
      gc.releaseResources();
    }
  }
);
