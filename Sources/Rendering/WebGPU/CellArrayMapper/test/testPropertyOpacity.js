import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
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

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU meshes blend with their property opacity in the default alpha mode',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
      const renderer = gc.registerResource(
        vtkRenderer.newInstance({ background: [0, 0, 0] })
      );
      renderWindow.addRenderer(renderer);
      const view = gc.registerResource(
        renderWindow.newAPISpecificView('WebGPU')
      );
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
      const translucent = addPlane(gc, renderer, 0, [1, 0, 0], 0.5);
      expect(translucent.getProperty().getAlphaMode()).toBe(0);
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
      const rgb = Array.from(data.subarray(center, center + 3));
      // Half red over opaque green.
      [128, 128, 0].forEach((channel, i) => {
        expect(Math.abs(rgb[i] - channel), `${rgb}`).toBeLessThanOrEqual(4);
      });
    } finally {
      gc.releaseResources();
    }
  }
);
