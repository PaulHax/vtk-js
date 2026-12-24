import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import { FieldAssociations } from 'vtk.js/Sources/Common/DataModel/DataSet/Constants';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import testUtils, {
  countDifferingPixels,
} from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 64;

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU meshes draw their edges the same after a point selection',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
      const renderer = gc.registerResource(vtkRenderer.newInstance());
      renderWindow.addRenderer(renderer);
      const view = gc.registerResource(
        renderWindow.newAPISpecificView('WebGPU')
      );
      view.setContainer(testUtils.createRenderContainer(gc, SIZE));
      renderWindow.addView(view);
      view.setSize(SIZE, SIZE);
      const source = gc.registerResource(
        vtkPlaneSource.newInstance({ xResolution: 4, yResolution: 4 })
      );
      const mapper = gc.registerResource(vtkMapper.newInstance());
      mapper.setInputConnection(source.getOutputPort());
      const actor = gc.registerResource(vtkActor.newInstance());
      actor.setMapper(mapper);
      actor.getProperty().setEdgeVisibility(true);
      renderer.addActor(actor);
      renderer.resetCamera();

      const draw = async () => {
        const image = view.captureNextImage();
        renderWindow.render();
        return testUtils.getImageDataFromURI(await image);
      };
      const before = await draw();

      // It brings the points in front of the surface that they are on.
      const selector = view.getSelector();
      selector.setFieldAssociation(FieldAssociations.FIELD_ASSOCIATION_POINTS);
      await selector.selectAsync(renderer, 0, 0, SIZE, SIZE);
      expect(countDifferingPixels(await draw(), before)).toBe(0);

      actor.getProperty().setEdgeVisibility(false);
      expect(countDifferingPixels(await draw(), before)).toBeGreaterThan(0);
    } finally {
      gc.releaseResources();
    }
  }
);
