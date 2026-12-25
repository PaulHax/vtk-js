import { it, expect } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import {
  createConeActor,
  createTrackedRenderView,
} from 'vtk.js/Sources/Testing/renderTestUtils';

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'vtkRenderWindow reports statistics between a restored context and the next render',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, renderWindow, view } = createTrackedRenderView(gc);
    renderer.addActor(createConeActor(gc));
    renderWindow.render();
    const drawn = renderWindow.getStatistics();
    expect(drawn.propCount).toBe(1);
    expect(drawn.triangles).toBeGreaterThan(0);

    view.restoreContext();
    expect(renderWindow.getStatistics().propCount).toBe(1);

    renderWindow.render();
    expect(renderWindow.getStatistics().triangles).toBe(drawn.triangles);
    gc.releaseResources();
  }
);
