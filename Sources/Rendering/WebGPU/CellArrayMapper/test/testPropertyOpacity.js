import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 32;

function addPlane(gc, renderer, z, color, opacity) {
  const source = gc.registerResource(
    vtkPlaneSource.newInstance({
      origin: [-2, -2, z],
      point1: [2, -2, z],
      point2: [-2, 2, z],
    })
  );
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(source.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  const property = actor.getProperty();
  property.setColor(...color);
  property.setOpacity(opacity);
  property.setLighting(false);
  renderer.addActor(actor);
  return actor;
}

// A plane in the default alpha mode in front of an opaque green plane, as
// returned by addTranslucent, and the RGB at the center of the view.
async function renderOverGreen(gc, addTranslucent) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(
    vtkRenderer.newInstance({ background: [0, 0, 0] })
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

  addPlane(gc, renderer, -1, [0, 1, 0], 1);
  const front = addTranslucent(renderer);
  expect(front.getProperty().getAlphaMode()).toBe(0);
  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(1);
  camera.setFocalPoint(0, 0, 0);
  camera.setPosition(0, 0, 4);
  camera.setClippingRange(1, 8);

  const image = view.captureNextImage();
  renderWindow.render();
  const { data, width } = await testUtils.getImageDataFromURI(await image);
  const center = ((SIZE / 2) * width + SIZE / 2) * 4;
  return Array.from(data.subarray(center, center + 3));
}

function expectRGB(actual, expected) {
  expected.forEach((channel, i) => {
    expect(Math.abs(actual[i] - channel), `${actual}`).toBeLessThanOrEqual(4);
  });
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU meshes blend with their property opacity in the default alpha mode',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const rgb = await renderOverGreen(gc, (renderer) =>
        addPlane(gc, renderer, 0, [1, 0, 0], 0.5)
      );
      // Half red over opaque green.
      expectRGB(rgb, [128, 128, 0]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU meshes blend with their colour alpha in the default alpha mode',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const rgb = await renderOverGreen(gc, (renderer) => {
        const actor = addPlane(gc, renderer, 0, [1, 1, 1], 1);
        const mapper = actor.getMapper();
        mapper.setColorModeToDirectScalars();
        // Half-transparent red at every point.
        const polyData = mapper.getInputData();
        const values = new Uint8Array(polyData.getNumberOfPoints() * 4);
        for (let i = 0; i < values.length; i += 4) {
          values[i] = 255;
          values[i + 3] = 128;
        }
        polyData
          .getPointData()
          .setScalars(
            vtkDataArray.newInstance({ numberOfComponents: 4, values })
          );
        return actor;
      });
      expectRGB(rgb, [128, 128, 0]);
    } finally {
      gc.releaseResources();
    }
  }
);
