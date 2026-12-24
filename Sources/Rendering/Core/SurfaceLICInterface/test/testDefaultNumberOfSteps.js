import { it, expect } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import { createTrackedRenderView } from 'vtk.js/Sources/Testing/renderTestUtils';
import 'vtk.js/Sources/Rendering/OpenGL/Profiles/LIC';

import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkSurfaceLICMapper from 'vtk.js/Sources/Rendering/Core/SurfaceLICMapper';

// Mean difference between the pixels of a square region and those `dx` columns
// and `dy` rows further
function meanDifference(pixels, size, dx, dy) {
  let sum = 0;
  for (let y = 0; y < size - dy; y++) {
    for (let x = 0; x < size - dx; x++) {
      sum += Math.abs(
        pixels[4 * (y * size + x)] - pixels[4 * ((y + dy) * size + x + dx)]
      );
    }
  }
  return sum / ((size - dx) * (size - dy));
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'vtkSurfaceLICInterface smears the noise along the flow by default',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, renderWindow, view } = createTrackedRenderView(gc);

    // A plane that faces the camera, with a flow along x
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
    const licInterface = mapper.getLicInterface();
    licInterface.setEnableLIC(true);
    const actor = gc.registerResource(vtkActor.newInstance());
    actor.setMapper(mapper);
    renderer.addActor(actor);
    renderer.resetCamera();
    renderWindow.render();

    const size = 100;
    const [width, height] = view.getSize();
    const gl = view.getContext();
    const pixels = new Uint8Array(4 * size * size);
    gl.readPixels(
      (width - size) / 2,
      (height - size) / 2,
      size,
      size,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      pixels
    );

    // Pixels one noise grain apart are unrelated, except along a streak
    const grain = licInterface.getNoiseGrainSize();
    const along = meanDifference(pixels, size, grain, 0);
    const across = meanDifference(pixels, size, 0, grain);
    expect(across).toBeGreaterThan(0);
    expect(along / across).toBeLessThan(0.6);
    expect(licInterface.getNumberOfSteps()).toBe(40);

    gc.releaseResources();
  }
);
