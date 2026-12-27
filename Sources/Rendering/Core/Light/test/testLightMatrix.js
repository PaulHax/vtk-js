import { expect, it } from 'vitest';
import { mat4 } from 'gl-matrix';

import 'vtk.js/Sources/Rendering/Profiles/Geometry';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import testUtils, { centerPixel } from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 32;

// The light starts below a white plane, and the matrix puts it above.
it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'a light keeps the matrix that it got before its type changed',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
      const renderer = gc.registerResource(vtkRenderer.newInstance());
      renderWindow.addRenderer(renderer);
      const view = gc.registerResource(
        renderWindow.newAPISpecificView('WebGL')
      );
      view.setContainer(testUtils.createRenderContainer(gc, SIZE));
      renderWindow.addView(view);
      view.setSize(SIZE, SIZE);

      const source = gc.registerResource(
        vtkPlaneSource.newInstance({
          origin: [-2, -2, 0],
          point1: [2, -2, 0],
          point2: [-2, 2, 0],
        })
      );
      const mapper = gc.registerResource(vtkMapper.newInstance());
      mapper.setInputConnection(source.getOutputPort());
      const actor = gc.registerResource(vtkActor.newInstance());
      actor.setMapper(mapper);
      renderer.addActor(actor);

      renderer.createLight();
      const [light] = renderer.getLights();
      light.setPositional(true);
      light.setConeAngle(90);
      light.setPosition(0, 0, -2);
      light.setFocalPoint(0, 0, -3);
      light.setTransformMatrix(mat4.fromTranslation(mat4.create(), [0, 0, 4]));
      light.setLightType('SceneLight');

      const camera = renderer.getActiveCamera();
      camera.setPosition(0, 0, 4);
      camera.setFocalPoint(0, 0, 0);
      camera.setClippingRange(1, 8);

      const image = view.captureNextImage();
      renderWindow.render();
      const [red] = centerPixel(
        await testUtils.getImageDataFromURI(await image)
      );
      expect(red).toBeGreaterThan(200);
    } finally {
      gc.releaseResources();
    }
  }
);
