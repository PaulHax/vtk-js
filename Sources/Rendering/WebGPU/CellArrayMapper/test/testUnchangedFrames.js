import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkTexture from 'vtk.js/Sources/Rendering/Core/Texture';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 32;

function solidImage(rgb) {
  const image = new ImageData(4, 4);
  for (let i = 0; i < image.data.length; i += 4) {
    image.data.set([...rgb, 255], i);
  }
  return image;
}

// A unit plane in front of a parallel camera, drawn unlit with a texture,
// and a function that renders and returns the RGB at the center of the view.
async function createScene(gc) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(
    vtkRenderer.newInstance({ background: [0, 0, 1] })
  );
  renderWindow.addRenderer(renderer);
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);
  await new Promise((resolve) => {
    const ready = view.onInitialized(() => {
      ready.unsubscribe();
      resolve();
    });
    view.initialize();
  });

  const source = gc.registerResource(
    vtkPlaneSource.newInstance({
      origin: [-2, -2, 0],
      point1: [2, -2, 0],
      point2: [-2, 2, 0],
    })
  );
  source.update();
  const polyData = source.getOutputData();
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputData(polyData);
  mapper.setStatic(true);
  const texture = gc.registerResource(vtkTexture.newInstance());
  texture.setJsImageData(solidImage([255, 0, 0]));
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.addTexture(texture);
  actor.getProperty().setLighting(false);
  renderer.addActor(actor);

  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(1);
  camera.setFocalPoint(0, 0, 0);
  camera.setPosition(0, 0, 4);
  camera.setClippingRange(1, 8);

  const centerRGB = async () => {
    const image = view.captureNextImage();
    renderWindow.render();
    const { data, width } = await testUtils.getImageDataFromURI(await image);
    const center = ((SIZE / 2) * width + SIZE / 2) * 4;
    return Array.from(data.subarray(center, center + 3));
  };
  return { renderWindow, polyData, texture, actor, centerRGB };
}

function expectRGB(actual, expected) {
  expected.forEach((channel, i) => {
    expect(Math.abs(actual[i] - channel), `${actual}`).toBeLessThanOrEqual(4);
  });
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU meshes draw the same after frames without changes, and follow texture, geometry and visibility changes',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      expectRGB(await scene.centerRGB(), [255, 0, 0]);
      // Frames without changes reuse what the first frame prepared.
      expectRGB(await scene.centerRGB(), [255, 0, 0]);
      expectRGB(await scene.centerRGB(), [255, 0, 0]);

      // New texture content
      scene.texture.setJsImageData(solidImage([0, 255, 0]));
      expectRGB(await scene.centerRGB(), [0, 255, 0]);

      // Points edited in place move the plane away from the center.
      const points = scene.polyData.getPoints();
      const values = points.getData();
      for (let i = 0; i < values.length; i += 3) {
        values[i] += 10;
      }
      points.modified();
      expectRGB(await scene.centerRGB(), [0, 0, 255]);
      for (let i = 0; i < values.length; i += 3) {
        values[i] -= 10;
      }
      points.modified();
      expectRGB(await scene.centerRGB(), [0, 255, 0]);

      // Changes made while the actor is hidden show once it is visible.
      scene.actor.setVisibility(false);
      expectRGB(await scene.centerRGB(), [0, 0, 255]);
      scene.texture.setJsImageData(solidImage([255, 255, 0]));
      expectRGB(await scene.centerRGB(), [0, 0, 255]);
      scene.actor.setVisibility(true);
      expectRGB(await scene.centerRGB(), [255, 255, 0]);
    } finally {
      gc.releaseResources();
    }
  }
);
