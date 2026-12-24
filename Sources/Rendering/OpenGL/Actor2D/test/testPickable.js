import { it, expect } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import {
  createConeActor,
  createTrackedRenderView,
} from 'vtk.js/Sources/Testing/renderTestUtils';

import vtkActor2D from 'vtk.js/Sources/Rendering/Core/Actor2D';
import vtkCoordinate from 'vtk.js/Sources/Rendering/Core/Coordinate';
import vtkMapper2D from 'vtk.js/Sources/Rendering/Core/Mapper2D';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import { FieldAssociations } from 'vtk.js/Sources/Common/DataModel/DataSet/Constants';

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'hardware selection ignores a 2D actor that is not pickable',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, renderWindow, view } = createTrackedRenderView(gc);
    const cone = createConeActor(gc);
    renderer.addActor(cone);

    // A plane in front of the cone
    const plane = gc.registerResource(vtkPlaneSource.newInstance());
    const world = vtkCoordinate.newInstance();
    world.setCoordinateSystemToWorld();
    const mapper = gc.registerResource(vtkMapper2D.newInstance());
    mapper.setInputConnection(plane.getOutputPort());
    mapper.setTransformCoordinate(world);
    const overlay = gc.registerResource(vtkActor2D.newInstance());
    overlay.setMapper(mapper);
    renderer.addActor2D(overlay);
    renderer.resetCamera();
    renderWindow.render();

    const selector = gc.registerResource(view.createSelector());
    selector.setFieldAssociation(FieldAssociations.FIELD_ASSOCIATION_CELLS);
    const [x, y] = view.getSize().map((length) => Math.floor(length / 2));
    const selectProp = async () => {
      const selection = await selector.selectAsync(renderer, x, y, x, y);
      return selection[0]?.getProperties().prop;
    };

    expect((await selectProp()) === overlay).toBe(true);
    overlay.setPickable(false);
    expect((await selectProp()) === cone).toBe(true);

    gc.releaseResources();
  }
);
