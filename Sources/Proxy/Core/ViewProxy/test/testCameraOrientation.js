import { describe, it, expect } from 'vitest';
import macro from 'vtk.js/Sources/macros';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkCubeSource from 'vtk.js/Sources/Filters/Sources/CubeSource';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkViewProxy from 'vtk.js/Sources/Proxy/Core/ViewProxy';
import vtkView2DProxy from 'vtk.js/Sources/Proxy/Core/View2DProxy';

// An explicit pose, so that these tests do not depend on the default view.
const START = { axis: 1, orientation: 1, viewUp: [0, 0, 1] };

function expectVector(actual, expected) {
  actual.forEach((value, index) => expect(value).toBeCloseTo(expected[index]));
}

function expectMarkerOrientation(view) {
  const markerRenderer = view
    .getRenderWindow()
    .getRenderers()
    .find((renderer) => renderer !== view.getRenderer());
  const markerCamera = markerRenderer.getActiveCamera();
  const camera = view.getCamera();
  expectVector(
    markerCamera.getDirectionOfProjection(),
    camera.getDirectionOfProjection()
  );
  expectVector(markerCamera.getViewUp(), camera.getViewUp());
}

async function withView(factory, options, callback) {
  const warnings = [];
  macro.setLoggerFunction('warn', (...args) => warnings.push(args));
  let view;
  try {
    view = factory.newInstance(options);
    await callback(view);
  } finally {
    view?.delete();
    macro.setLoggerFunction('warn', console.warn);
  }
  expect(warnings).toEqual([]);
}

describe.each([
  ['vtkViewProxy', vtkViewProxy, 1],
  ['vtkView2DProxy', vtkView2DProxy, 2],
])('%s camera orientation', (name, factory, defaultAxis) => {
  it.each([
    [{}, defaultAxis],
    [{ axis: 0 }, 0],
    [{ axis: 1 }, 1],
    [{ axis: 2 }, 2],
  ])('has a valid default view for %j', (options, axis) =>
    withView(factory, options, (view) => {
      const direction = [0, 0, 0];
      direction[axis] = 1;
      const viewUp = axis === 2 ? [0, 1, 0] : [0, 0, 1];
      const camera = view.getCamera();

      view.getRenderer().resetCamera([-1, 1, -1, 1, -1, 1]);
      expectVector(camera.getDirectionOfProjection(), direction);
      expectVector(camera.getViewUp(), viewUp);
      expectMarkerOrientation(view);
    })
  );

  it('uses the requested initial axis, sign, and view-up', () =>
    withView(
      factory,
      { axis: 2, orientation: -1, viewUp: [0, 1, 0] },
      (view) => {
        const camera = view.getCamera();
        expectVector(camera.getPosition(), [0, 0, -1]);
        expectVector(camera.getFocalPoint(), [0, 0, 0]);
        expectVector(camera.getDirectionOfProjection(), [0, 0, 1]);
        expectVector(camera.getViewUp(), [0, 1, 0]);
        expectMarkerOrientation(view);
      }
    ));

  it('keeps the marker aligned when switching viewing axes', () =>
    withView(factory, START, async (view) => {
      const orientations = [
        [0, 1, [0, 0, 1]],
        [2, 1, [0, 1, 0]],
        [1, -1, [0, 0, 1]],
        [0, -1, [0, 0, 1]],
        [2, -1, [0, 1, 0]],
        [1, 1, [0, 0, 1]],
      ];
      for (const [axis, orientation, viewUp] of orientations) {
        await view.updateOrientation(axis, orientation, viewUp);
        const position = [0, 0, 0];
        position[axis] = orientation;
        const direction = position.map((value) => -value);
        expectVector(view.getCamera().getPosition(), position);
        expectVector(view.getCamera().getDirectionOfProjection(), direction);
        expectVector(view.getCamera().getViewUp(), viewUp);
        expectMarkerOrientation(view);
      }
    }));

  it('updates the marker when only view-up changes', () =>
    withView(factory, START, async (view) => {
      await view.moveCamera([1, 2, 3], [1, 2, 8], [0, 1, 0]);
      expectVector(view.getCamera().getFocalPoint(), [1, 2, 3]);
      expectVector(view.getCamera().getPosition(), [1, 2, 8]);
      expectMarkerOrientation(view);

      await view.moveCamera([1, 2, 3], [1, 2, 8], [0, -1, 0]);
      expectVector(view.getCamera().getViewUp(), [0, -1, 0]);
      expectMarkerOrientation(view);
    }));

  it('fits visible bounds while preserving the requested orientation', () =>
    withView(factory, START, async (view) => {
      const source = vtkCubeSource.newInstance({
        center: [4, -3, 2],
        xLength: 2,
        yLength: 4,
        zLength: 6,
      });
      const mapper = vtkMapper.newInstance();
      const actor = vtkActor.newInstance();
      mapper.setInputConnection(source.getOutputPort());
      actor.setMapper(mapper);
      view.addRepresentation(actor);
      try {
        await view.updateOrientation(0, -1, [0, 0, 1]);
        const camera = view.getCamera();
        expectVector(camera.getFocalPoint(), [4, -3, 2]);
        expectVector(camera.getDirectionOfProjection(), [1, 0, 0]);
        expectVector(camera.getViewUp(), [0, 0, 1]);
        expect(camera.getPosition()[0]).toBeLessThan(actor.getBounds()[0]);
        expectMarkerOrientation(view);
      } finally {
        view.removeRepresentation(actor);
        actor.delete();
        mapper.delete();
        source.delete();
      }
    }));

  it('aligns the marker after an animated camera move', () =>
    withView(factory, START, async (view) => {
      view.getInteractor().initialize();
      await view.moveCamera([0, 0, 0], [1, 0, 0], [0, 1, 0], 4);
      expectVector(view.getCamera().getPosition(), [1, 0, 0]);
      expectVector(view.getCamera().getDirectionOfProjection(), [-1, 0, 0]);
      expectVector(view.getCamera().getViewUp(), [0, 1, 0]);
      expectMarkerOrientation(view);
    }));
});
