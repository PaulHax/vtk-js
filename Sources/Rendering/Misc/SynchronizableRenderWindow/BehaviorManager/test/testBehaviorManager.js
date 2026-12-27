import { it, expect } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindowInteractor from 'vtk.js/Sources/Rendering/Core/RenderWindowInteractor';
import vtkSynchronizableRenderWindow from 'vtk.js/Sources/Rendering/Misc/SynchronizableRenderWindow';
import { applyBehaviors } from 'vtk.js/Sources/Rendering/Misc/SynchronizableRenderWindow/BehaviorManager';

// A window with a main renderer and one that draws the orientation axes
function createWindow(viewId) {
  const gc = testUtils.createGarbageCollector();
  const context = vtkSynchronizableRenderWindow.getSynchronizerContext(viewId);
  const renderWindow = gc.registerResource(
    vtkSynchronizableRenderWindow.newInstance({ synchronizerContext: context })
  );
  renderWindow.setSynchronizedViewId(viewId);
  renderWindow.setInteractor(
    gc.registerResource(vtkRenderWindowInteractor.newInstance())
  );
  const main = gc.registerResource(vtkRenderer.newInstance());
  const axes = gc.registerResource(vtkRenderer.newInstance());
  axes.setInteractive(false);
  renderWindow.addRenderer(main);
  renderWindow.addRenderer(axes);
  context.registerInstance('main', main);
  context.registerInstance('axes', axes);

  return {
    applyBehaviors: (behaviors) =>
      applyBehaviors(renderWindow, { behaviors }, context),
    axesCamera: axes.getActiveCamera(),
    // Move the main camera and return where the axes camera ends up
    moveMainCamera: (...position) => {
      main.getActiveCamera().setPosition(...position);
      return axes.getActiveCamera().getPosition();
    },
  };
}

it('autoOrientation keeps the axes aligned until it leaves the state', () => {
  const view = createWindow('autoOrientation');

  view.applyBehaviors({ autoOrientation: 1 });
  expect(view.moveMainCamera(10, 0, 0)).toEqual([6.8, 0, 0]);

  // Every new state repeats the behavior
  view.applyBehaviors({ autoOrientation: 1 });
  expect(view.moveMainCamera(0, 10, 0)).toEqual([0, 6.8, 0]);

  view.applyBehaviors({});
  expect(view.moveMainCamera(10, 0, 0)).toEqual([0, 6.8, 0]);
});

it('autoOrientation leaves the axes camera of a state where it is', () => {
  const view = createWindow('axesCameraOfState');
  view.axesCamera.setPosition(3, 0, 0);

  view.applyBehaviors({ autoOrientation: 1 });
  view.applyBehaviors({ autoOrientation: 1 });
  expect(view.axesCamera.getPosition()).toEqual([3, 0, 0]);

  expect(view.moveMainCamera(0, 10, 0)).toEqual([0, 6.8, 0]);
});

it('a CameraSync stops when it leaves the state', () => {
  const view = createWindow('cameraSync');
  const cameraSync = {
    type: 'CameraSync',
    srcRenderer: 'main',
    dstRenderer: 'axes',
    actorBounds: [-1, 1, -1, 1, -1, 1],
  };

  view.applyBehaviors({ widget1: cameraSync });
  expect(view.moveMainCamera(10, 0, 0)).toEqual([6.8, 0, 0]);

  view.applyBehaviors({ widget2: cameraSync });
  expect(view.moveMainCamera(0, 10, 0)).toEqual([0, 6.8, 0]);

  view.applyBehaviors({});
  expect(view.moveMainCamera(10, 0, 0)).toEqual([0, 6.8, 0]);
});
