import { it, expect, onTestFinished } from 'vitest';
import macro from 'vtk.js/Sources/macros';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

import vtkGenericRenderWindow from 'vtk.js/Sources/Rendering/Misc/GenericRenderWindow';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkResliceCursorWidget from 'vtk.js/Sources/Widgets/Widgets3D/ResliceCursorWidget';
import vtkWidgetManager from 'vtk.js/Sources/Widgets/Core/WidgetManager';
import { ViewTypes } from 'vtk.js/Sources/Widgets/Core/WidgetManager/Constants';

function createRenderWindow(gc) {
  const genericRenderWindow = gc.registerResource(
    vtkGenericRenderWindow.newInstance({ listenWindowResize: false })
  );
  genericRenderWindow.setContainer(testUtils.createRenderContainer(gc));
  genericRenderWindow.resize();
  return genericRenderWindow;
}

// One reslice cursor in the three views of a multiplanar layout
function createSharedCursor(gc, renderers) {
  const widget = gc.registerResource(vtkResliceCursorWidget.newInstance());
  widget.setImage(testUtils.createImage([10, 10, 10], [1, 1, 1]));
  const [center] = widget.getWidgetState().getStatesWithLabel('center');
  const viewTypes = [
    ViewTypes.YZ_PLANE,
    ViewTypes.XZ_PLANE,
    ViewTypes.XY_PLANE,
  ];
  const views = renderers.map((renderer, index) => {
    const widgetManager = vtkWidgetManager.newInstance();
    widgetManager.setRenderer(renderer);
    const viewWidget = widgetManager.addWidget(widget, viewTypes[index]);
    const interactor = viewWidget.getInteractor();
    const callData = { position: { x: 100, y: 100 }, pokedRenderer: renderer };
    return {
      widgetManager,
      viewWidget,
      interactor,
      press: () => {
        viewWidget.activateHandle({ selectedState: center });
        viewWidget.handleLeftButtonPress(callData);
      },
      release: () => viewWidget.handleLeftButtonRelease(callData),
    };
  });
  return {
    widget,
    views,
    getAnimating: () => views.map(({ interactor }) => interactor.isAnimating()),
  };
}

function createSeparateViews(gc) {
  return createSharedCursor(
    gc,
    [0, 1, 2].map(() => createRenderWindow(gc).getRenderer())
  );
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'stops every view when the one being dragged goes away',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { views, getAnimating } = createSeparateViews(gc);
    views[0].press();
    expect(getAnimating()).toEqual([true, true, true]);

    views[0].widgetManager.delete();
    expect(getAnimating()).toEqual([false, false, false]);

    views.forEach(({ widgetManager }) => widgetManager.delete());
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'stops a view that goes away while another one is dragged',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { widget, views, getAnimating } = createSeparateViews(gc);
    views[0].press();

    views[1].widgetManager.removeWidget(widget);
    expect(getAnimating()).toEqual([true, false, true]);

    views[0].release();
    expect(getAnimating()).toEqual([false, false, false]);

    views.forEach(({ widgetManager }) => widgetManager.delete());
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'keeps animating a render window that still shows the cursor',
  () => {
    const gc = testUtils.createGarbageCollector();
    const shared = createRenderWindow(gc);
    const secondRenderer = gc.registerResource(vtkRenderer.newInstance());
    shared.getRenderWindow().addRenderer(secondRenderer);
    const { widget, views, getAnimating } = createSharedCursor(gc, [
      createRenderWindow(gc).getRenderer(),
      shared.getRenderer(),
      secondRenderer,
    ]);
    // both views on the shared interactor ask it to animate, which it reports
    macro.setLoggerFunction('warn', () => {});
    onTestFinished(() => macro.setLoggerFunction('warn', console.warn));
    views[0].press();

    views[1].widgetManager.removeWidget(widget);
    expect(getAnimating()).toEqual([true, true, true]);

    views[0].release();
    expect(getAnimating()).toEqual([false, false, false]);

    views.forEach(({ widgetManager }) => widgetManager.delete());
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'stops every view when an application callback throws in one of them',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { views, getAnimating } = createSeparateViews(gc);
    views[0].press();
    views[1].interactor.onEndAnimation(() => {
      throw new Error('application error');
    });

    expect(() => views[0].widgetManager.delete()).toThrow('application error');
    expect(views[0].viewWidget.isDeleted()).toBe(true);
    expect(getAnimating()).toEqual([false, false, false]);

    views.forEach(({ widgetManager }) => widgetManager.delete());
    gc.releaseResources();
  }
);
