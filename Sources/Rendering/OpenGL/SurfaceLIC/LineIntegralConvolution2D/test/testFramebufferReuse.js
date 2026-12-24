import { it, expect } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import { createTrackedRenderView } from 'vtk.js/Sources/Testing/renderTestUtils';
import 'vtk.js/Sources/Rendering/OpenGL/Profiles/LIC';

import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkSurfaceLICMapper from 'vtk.js/Sources/Rendering/Core/SurfaceLICMapper';

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'vtkLineIntegralConvolution2D keeps its framebuffer between frames',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, renderWindow, tracker } = createTrackedRenderView(gc);

    const plane = gc.registerResource(
      vtkPlaneSource.newInstance({ xResolution: 1, yResolution: 1 })
    );
    const polyData = plane.getOutputData();
    const flow = [1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0];
    polyData.getPointData().addArray(
      vtkDataArray.newInstance({
        name: 'flow',
        numberOfComponents: 3,
        values: new Float32Array(flow),
      })
    );
    const mapper = gc.registerResource(vtkSurfaceLICMapper.newInstance());
    mapper.setInputData(polyData);
    mapper.setInputArrayToProcess(0, 'flow', 'PointData');
    mapper.getLicInterface().setEnableLIC(true);
    const actor = gc.registerResource(vtkActor.newInstance());
    actor.setMapper(mapper);
    renderer.addActor(actor);
    renderer.resetCamera();
    renderWindow.render();

    const objectsAfterFirstFrame = tracker.count();
    for (let frame = 0; frame < 3; frame++) {
      renderer.getActiveCamera().azimuth(1);
      renderWindow.render();
    }
    expect(tracker.count()).toBe(objectsAfterFirstFrame);

    gc.releaseResources();
  }
);
