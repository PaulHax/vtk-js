import { it, expect } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import { createFailingScene } from 'vtk.js/Sources/Testing/renderTestUtils';

import vtkGenericRenderWindow from 'vtk.js/Sources/Rendering/Misc/GenericRenderWindow';
import vtkPolyLineWidget from 'vtk.js/Sources/Widgets/Widgets3D/PolyLineWidget';
import vtkWidgetManager from 'vtk.js/Sources/Widgets/Core/WidgetManager';

// A widget with one handle, and a function that picks at that handle.
function createPickedWidget(gc, { renderer, renderWindow, view }) {
  const widgetManager = gc.registerResource(vtkWidgetManager.newInstance());
  widgetManager.setRenderer(renderer);
  const widget = gc.registerResource(vtkPolyLineWidget.newInstance());
  const viewWidget = widgetManager.addWidget(widget);
  const handleOrigin = [0, 0.8, 0];
  widget.getWidgetState().addHandle().setOrigin(handleOrigin);
  renderWindow.render();
  const [x, y] = view
    .worldToDisplay(...handleOrigin, renderer)
    .map((coordinate) => Math.floor(coordinate));
  return {
    viewWidget,
    pickHandle: () => widgetManager.getSelectedDataForXY(x, y),
  };
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'picks widgets again after a selection render throws',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const scene = createFailingScene(gc);
    const { viewWidget, pickHandle } = createPickedWidget(gc, scene);

    scene.filter.setFailing(true);
    await expect(pickHandle()).rejects.toThrow('filter failed');

    scene.filter.setFailing(false);
    const picked = await pickHandle();
    expect(picked.widget).toBe(viewWidget);
    gc.releaseResources();
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'picks widgets again after the WebGPU device goes away during a pick',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const genericRenderWindow = gc.registerResource(
      vtkGenericRenderWindow.newInstance({
        defaultViewAPI: 'WebGPU',
        listenWindowResize: false,
      })
    );
    genericRenderWindow.setContainer(testUtils.createRenderContainer(gc));
    genericRenderWindow.resize();
    const view = genericRenderWindow.getApiSpecificRenderWindow();
    await view.initialize();
    const renderer = genericRenderWindow.getRenderer();
    renderer.resetCamera([-1, 1, -1, 1, -1, 1]);
    const { viewWidget, pickHandle } = createPickedWidget(gc, {
      renderer,
      renderWindow: genericRenderWindow.getRenderWindow(),
      view,
    });
    expect((await pickHandle()).widget).toBe(viewWidget);

    const pickedDuringRelease = pickHandle();
    view.releaseGraphicsResources();
    await expect(pickedDuringRelease).rejects.toThrow();

    expect((await pickHandle()).widget).toBe(viewWidget);
    gc.releaseResources();
  }
);
