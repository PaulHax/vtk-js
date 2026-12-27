import { expect, it, vi } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import {
  createTrackedRenderView,
  readCenterPixel,
} from 'vtk.js/Sources/Testing/renderTestUtils';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import macro from 'vtk.js/Sources/macros';
import vtkGenericRenderWindow from 'vtk.js/Sources/Rendering/Misc/GenericRenderWindow';
import vtkPolyLineWidget from 'vtk.js/Sources/Widgets/Widgets3D/PolyLineWidget';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkWidgetManager from 'vtk.js/Sources/Widgets/Core/WidgetManager';
import { CaptureOn } from 'vtk.js/Sources/Widgets/Core/WidgetManager/Constants';

import noScaleInPixelsWithPerspectiveBaseline from './testNoScaleInPixelsWithPerspectiveBaseline.png';
import noScaleInPixelsWithParallelBaseline from './testNoScaleInPixelsWithParallelBaseline.png';

import scaleInPixelsWithPerspectiveBaseline from './testScaleInPixelsWithPerspectiveBaseline.png';
import scaleInPixelsWithParallelBaseline from './testScaleInPixelsWithParallelBaseline.png';

it('Test vtkWidgetManager', () => {
  const container = document.querySelector('body');
  const rwContainer = document.createElement('div');
  container.appendChild(rwContainer);
  const grw = vtkGenericRenderWindow.newInstance({ listenWindowResize: false });
  grw.setContainer(rwContainer);

  const widgetManager = vtkWidgetManager.newInstance();
  widgetManager.setRenderer(grw.getRenderer());

  const widget = vtkPolyLineWidget.newInstance();
  widgetManager.addWidget(widget);
  widgetManager.getState();

  container.removeChild(rwContainer);
});

it.skipIf(__VTK_TEST_NO_WEBGL__)('Test getPixelWorldHeightAtCoord', () => {
  const gc = testUtils.createGarbageCollector();

  const container = document.querySelector('body');
  const rwContainer = gc.registerDOMElement(document.createElement('div'));
  // maintain consistent container size across browsers
  rwContainer.style.width = '300px';
  rwContainer.style.height = '300px';

  container.appendChild(rwContainer);

  const grw = vtkGenericRenderWindow.newInstance({ listenWindowResize: false });
  grw.setContainer(rwContainer);

  const widgetManager = gc.registerResource(vtkWidgetManager.newInstance());
  widgetManager.setRenderer(grw.getRenderer());

  const widget = vtkPolyLineWidget.newInstance();
  const viewWidget = widgetManager.addWidget(widget);
  widget.getWidgetState().addHandle().setOrigin([-10, 50, 100]);
  const handle1 = widget.getWidgetState().addHandle();
  handle1.setOrigin([10, 50, 100]);
  handle1.setScale1(300); // fill total height
  widget.getWidgetState().addHandle().setOrigin([30, 50, 300]);

  const camera = grw.getRenderer().getActiveCamera();
  camera.setPosition(10, 50, 400);
  camera.setFocalPoint(10, 50, 100);
  grw.getInteractor().render();

  function testNoScaleInPixelsWithPerspective() {
    viewWidget.setScaleInPixels(false);
    camera.setParallelProjection(false);
    camera.setParallelScale(1);

    const promise = grw
      .getApiSpecificRenderWindow()
      .captureNextImage()
      .then((image) =>
        testUtils.compareImages(
          image,
          [noScaleInPixelsWithPerspectiveBaseline],
          'Widgets/Core/WidgetManager/test/testNoScaleInPixelsWithPerspective',
          0.5
        )
      );
    // Trigger a next image
    grw.getInteractor().render();
    return promise;
  }

  function testNoScaleInPixelsWithParallel() {
    viewWidget.setScaleInPixels(false);
    camera.setParallelProjection(true);
    camera.setParallelScale(100);

    const promise = grw
      .getApiSpecificRenderWindow()
      .captureNextImage()
      .then((image) =>
        testUtils.compareImages(
          image,
          [noScaleInPixelsWithParallelBaseline],
          'Widgets/Core/WidgetManager/test/testNoScaleInPixelsWithParallel',
          0.5
        )
      );
    // Trigger a next image
    grw.getInteractor().render();
    return promise;
  }

  function testScaleInPixelsWithPerspective() {
    viewWidget.setScaleInPixels(true);
    camera.setParallelProjection(false);
    camera.setParallelScale(1);

    const promise = grw
      .getApiSpecificRenderWindow()
      .captureNextImage()
      .then((image) =>
        testUtils.compareImages(
          image,
          [scaleInPixelsWithPerspectiveBaseline],
          'Widgets/Core/WidgetManager/test/testScaleInPixelsWithPerspective',
          0.5
        )
      );
    // Trigger a next image
    grw.getInteractor().render();
    return promise;
  }

  function testScaleInPixelsWithParallel() {
    viewWidget.setScaleInPixels(true);
    camera.setParallelProjection(true);
    camera.setParallelScale(100);

    const promise = grw
      .getApiSpecificRenderWindow()
      .captureNextImage()
      .then((image) =>
        testUtils.compareImages(
          image,
          [scaleInPixelsWithParallelBaseline],
          'Widgets/Core/WidgetManager/test/scaleInPixelsWithParallel',
          0.5
        )
      );
    // Trigger a next image
    grw.getInteractor().render();
    return promise;
  }

  return [
    testNoScaleInPixelsWithPerspective,
    testNoScaleInPixelsWithParallel,
    testScaleInPixelsWithPerspective,
    testScaleInPixelsWithParallel,
  ]
    .reduce((current, next) => current.then(next), Promise.resolve())
    .finally(gc.releaseResources);
});

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'cleans up an in-flight selection and its view widgets when deleted',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { tracker, renderer, renderWindow, emptySceneObjects } =
      createTrackedRenderView(gc);

    const widgetManager = vtkWidgetManager.newInstance();
    widgetManager.setRenderer(renderer);
    const widget = gc.registerResource(vtkPolyLineWidget.newInstance());
    const viewWidget = widgetManager.addWidget(widget);
    renderWindow.render();

    const selection = widgetManager.getSelectedDataForXY(0, 0);
    expect(tracker.count()).toBeGreaterThan(emptySceneObjects);

    // application teardown order: manager first, with a selection in flight
    widgetManager.delete();
    await expect(selection).resolves.toEqual({});

    expect(renderer.getActors()).not.toContain(viewWidget);
    expect(widget.getViewIds()).toEqual([]);

    // the view tree frees removed actors on the next render
    renderWindow.render();
    expect(tracker.count()).toBe(emptySceneObjects);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'releases the selector owned for a previous renderer',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { tracker, renderer, renderWindow, emptySceneObjects } =
      createTrackedRenderView(gc);

    const widgetManager = vtkWidgetManager.newInstance();
    widgetManager.setRenderer(renderer);
    await widgetManager.getSelectedDataForXY(0, 0);
    const selectorObjects = tracker.count();
    expect(selectorObjects).toBeGreaterThan(emptySceneObjects);

    // same-renderer setRenderer is still a full re-wire and releases the
    // selector built for the previous wiring
    widgetManager.setRenderer(renderer);
    expect(tracker.count()).toBe(emptySceneObjects);
    expect(widgetManager.get('_camera')._camera).toBe(
      renderer.getActiveCamera()
    );

    const otherRenderer = gc.registerResource(vtkRenderer.newInstance());
    renderWindow.addRenderer(otherRenderer);
    // create the view node the selector will pick against
    renderWindow.render();
    widgetManager.setRenderer(otherRenderer);
    expect(tracker.count()).toBe(emptySceneObjects);

    await widgetManager.getSelectedDataForXY(0, 0);
    expect(tracker.count()).toBeGreaterThan(emptySceneObjects);
    widgetManager.delete();
    expect(tracker.count()).toBe(emptySceneObjects);

    renderWindow.removeRenderer(otherRenderer);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'does not start a picking capture while deleting a focused widget',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { tracker, renderer, renderWindow, emptySceneObjects } =
      createTrackedRenderView(gc);

    const widgetManager = vtkWidgetManager.newInstance({
      captureOn: CaptureOn.MOUSE_RELEASE,
    });
    widgetManager.setRenderer(renderer);
    const widget = gc.registerResource(vtkPolyLineWidget.newInstance());
    widgetManager.addWidget(widget);
    renderWindow.render();

    // settle the initial capture so nothing in flight defers selector deletion
    await widgetManager.getSelectedDataForXY(0, 0);
    await new Promise((resolve) => setTimeout(resolve, 0));

    // deleting while focused would otherwise start a MOUSE_RELEASE capture
    // and defer freeing the selector behind it
    widgetManager.grabFocus(widget);
    const beforeDelete = tracker.count();

    widgetManager.delete();
    expect(tracker.count()).toBeLessThan(beforeDelete);

    renderWindow.render();
    expect(tracker.count()).toBe(emptySceneObjects);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'completes teardown when the view is deleted before a focused manager',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const tracker = testUtils.trackWebGLObjects();

    const genericRenderWindow = vtkGenericRenderWindow.newInstance({
      listenWindowResize: false,
    });
    genericRenderWindow.setContainer(testUtils.createRenderContainer(gc));
    genericRenderWindow.resize();
    const renderer = genericRenderWindow.getRenderer();
    const renderWindow = genericRenderWindow.getRenderWindow();
    renderWindow.render();
    const emptySceneObjects = tracker.count();

    const widgetManager = vtkWidgetManager.newInstance();
    widgetManager.setRenderer(renderer);
    const widget = gc.registerResource(vtkPolyLineWidget.newInstance());
    widgetManager.addWidget(widget);
    renderWindow.render();

    await widgetManager.getSelectedDataForXY(0, 0);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const interactor = renderWindow.getInteractor();
    widgetManager.grabFocus(widget);
    expect(interactor.isAnimating()).toBe(true);

    // an application that disposes the view before its widget manager
    genericRenderWindow.delete();
    widgetManager.delete();

    expect(widgetManager.isDeleted()).toBe(true);
    expect(interactor.isAnimating()).toBe(false);
    expect(tracker.count()).toBe(emptySceneObjects);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'drops the animation request of a focused widget deleted before the manager',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { tracker, renderer, renderWindow, emptySceneObjects } =
      createTrackedRenderView(gc);

    const widgetManager = vtkWidgetManager.newInstance();
    widgetManager.setRenderer(renderer);
    const widget = gc.registerResource(vtkPolyLineWidget.newInstance());
    const viewWidget = widgetManager.addWidget(widget);
    renderWindow.render();

    await widgetManager.getSelectedDataForXY(0, 0);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const interactor = renderWindow.getInteractor();
    widgetManager.grabFocus(widget);
    expect(interactor.isAnimating()).toBe(true);

    // the widget cannot cancel its own request once deleted
    viewWidget.delete();
    widgetManager.delete();

    expect(widgetManager.isDeleted()).toBe(true);
    expect(interactor.isAnimating()).toBe(false);
    renderWindow.render();
    expect(tracker.count()).toBe(emptySceneObjects);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'completes teardown after both a focused widget and its view were deleted',
  () => {
    const gc = testUtils.createGarbageCollector();
    const tracker = testUtils.trackWebGLObjects();
    const genericRenderWindow = vtkGenericRenderWindow.newInstance({
      listenWindowResize: false,
    });
    genericRenderWindow.setContainer(testUtils.createRenderContainer(gc));
    genericRenderWindow.resize();
    const renderer = genericRenderWindow.getRenderer();
    const renderWindow = genericRenderWindow.getRenderWindow();
    renderWindow.render();
    const emptySceneObjects = tracker.count();

    const widgetManager = vtkWidgetManager.newInstance();
    widgetManager.setRenderer(renderer);
    const widget = gc.registerResource(vtkPolyLineWidget.newInstance());
    const viewWidget = widgetManager.addWidget(widget);
    renderWindow.render();
    const interactor = renderWindow.getInteractor();
    widgetManager.grabFocus(widget);
    expect(interactor.isAnimating()).toBe(true);

    viewWidget.delete();
    genericRenderWindow.delete();
    expect(() => widgetManager.delete()).not.toThrow();

    expect(widgetManager.isDeleted()).toBe(true);
    expect(interactor.isAnimating()).toBe(false);
    expect(tracker.count()).toBe(emptySceneObjects);
  }
);

// A view whose widgets have one handle each, to hover and drag with the events
// a mouse causes.
function createWidgetView(
  gc,
  initialValues,
  newManager = vtkWidgetManager.newInstance
) {
  const genericRenderWindow = gc.registerResource(
    vtkGenericRenderWindow.newInstance({ listenWindowResize: false })
  );
  genericRenderWindow.setContainer(testUtils.createRenderContainer(gc));
  genericRenderWindow.resize();
  const renderer = genericRenderWindow.getRenderer();
  const renderWindow = genericRenderWindow.getRenderWindow();
  const view = genericRenderWindow.getApiSpecificRenderWindow();
  renderer.getActiveCamera().setParallelProjection(true);
  renderer.resetCamera([-1, 1, -1, 1, -1, 1]);
  renderWindow.render();
  const interactor = renderWindow.getInteractor();
  const widgetManager = newManager(initialValues);
  widgetManager.setRenderer(renderer);

  function addHandle(origin) {
    const widget = gc.registerResource(vtkPolyLineWidget.newInstance());
    const handle = widget.getWidgetState().addHandle();
    handle.setOrigin(origin);
    handle.setScale1(30);
    const viewWidget = widgetManager.addWidget(widget);
    renderWindow.render();
    const [x, y] = view.worldToDisplay(...origin, renderer).map(Math.floor);
    return { widget, viewWidget, position: { x, y } };
  }

  async function hover({ viewWidget, position }) {
    interactor.mouseMoveEvent({ position });
    await vi.waitFor(() =>
      expect(widgetManager.getActiveWidget()).toBe(viewWidget)
    );
  }

  const interactions = {
    focused: ({ widget }) => widgetManager.grabFocus(widget),
    dragged: async (handle) => {
      await hover(handle);
      interactor.leftButtonPressEvent({ position: handle.position });
      expect(handle.viewWidget.hasFocus()).toBe(false);
    },
  };

  return {
    genericRenderWindow,
    renderer,
    view,
    interactor,
    widgetManager,
    addHandle,
    hover,
    interactions,
  };
}

const removals = {
  'removeWidget()': (widgetManager, widget) =>
    widgetManager.removeWidget(widget),
  'removeWidgets()': (widgetManager) => widgetManager.removeWidgets(),
  'delete()': (widgetManager) => widgetManager.delete(),
};

const interruptions = Object.keys(removals).flatMap((removal) =>
  ['focused', 'dragged'].map((interaction) => ({ removal, interaction }))
);

it.skipIf(__VTK_TEST_NO_WEBGL__).each(interruptions)(
  'leaves the view idle and usable when $removal takes a $interaction widget',
  async ({ removal, interaction }) => {
    const gc = testUtils.createGarbageCollector();
    const { interactor, widgetManager, addHandle, hover, interactions } =
      createWidgetView(gc);
    const removed = addHandle([-0.5, 0, 0]);
    const other = addHandle([0.5, 0, 0]);
    await interactions[interaction](removed);
    expect(interactor.isAnimating()).toBe(true);

    removals[removal](widgetManager, removed.widget);

    expect(removed.viewWidget.isDeleted()).toBe(true);
    expect(interactor.isAnimating()).toBe(false);

    if (!widgetManager.isDeleted()) {
      await hover(
        other.viewWidget.isDeleted() ? addHandle([0.5, 0, 0]) : other
      );
      widgetManager.delete();
    }
    gc.releaseResources();
  }
);

// delete() drops the errors of a widget that loses its focus
const reportedInterruptions = interruptions.filter(
  ({ removal, interaction }) =>
    removal !== 'delete()' || interaction !== 'focused'
);

it.skipIf(__VTK_TEST_NO_WEBGL__).each(reportedInterruptions)(
  'reports an application error once $removal took a $interaction widget',
  async ({ removal, interaction }) => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, interactor, widgetManager, addHandle, ...view } =
      createWidgetView(gc);
    const removed = addHandle([-0.5, 0, 0]);
    const other = addHandle([0.5, 0, 0]);
    await view.interactions[interaction](removed);
    const subscription = interactor.onEndAnimation(() => {
      throw new Error('application error');
    });

    expect(() => removals[removal](widgetManager, removed.widget)).toThrow(
      'application error'
    );
    subscription.unsubscribe();

    expect(removed.viewWidget.isDeleted()).toBe(true);
    expect(interactor.isAnimating()).toBe(false);
    if (removal === 'removeWidget()') {
      expect(renderer.getViewProps()).toEqual([other.viewWidget]);
      await view.hover(other);
      widgetManager.delete();
    }
    expect(other.viewWidget.isDeleted()).toBe(true);
    expect(renderer.getViewProps()).toEqual([]);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__).each(['removeWidget()', 'delete()'])(
  'ends the interaction of a focused widget that is still shown in %s',
  (removal) => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, widgetManager, addHandle } = createWidgetView(gc);
    const { widget, viewWidget } = addHandle([0, 0, 0]);
    widgetManager.grabFocus(widget);

    const shown = [];
    viewWidget.onEndInteractionEvent(() => {
      shown.push(renderer.getViewProps().includes(viewWidget));
    });
    removals[removal](widgetManager, widget);
    expect(shown).toEqual([true]);
    // the state is shared with the other views of the widget
    expect(widget.getWidgetState().getMoveHandle().getActive()).toBe(false);

    widgetManager.delete();
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'removeWidgets() discards a focused widget without ending its interaction',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { interactor, widgetManager, addHandle } = createWidgetView(gc);
    const { widget, viewWidget } = addHandle([0, 0, 0]);
    widgetManager.grabFocus(widget);

    let endCount = 0;
    viewWidget.onEndInteractionEvent(() => {
      endCount += 1;
    });
    widgetManager.removeWidgets();
    expect(endCount).toBe(0);
    expect(viewWidget.isDeleted()).toBe(true);
    expect(interactor.isAnimating()).toBe(false);

    widgetManager.delete();
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'delete() takes a widget that the end of an interaction adds before it throws',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, widgetManager, addHandle } = createWidgetView(gc);
    const { widget, viewWidget } = addHandle([0, 0, 0]);
    widgetManager.grabFocus(widget);

    let added;
    viewWidget.onEndInteractionEvent(() => {
      added = addHandle([0.5, 0, 0]).viewWidget;
      throw new Error('application error');
    });
    expect(() => widgetManager.delete()).not.toThrow();
    expect(added.isDeleted()).toBe(true);
    expect(renderer.getViewProps()).toEqual([]);

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'draws the last frame of a deleted manager without its widgets',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { view, interactor, widgetManager, addHandle, interactions } =
      createWidgetView(gc);
    const background = readCenterPixel(view);
    const handle = addHandle([0, 0, 0]);
    expect(readCenterPixel(view)).not.toEqual(background);
    await interactions.dragged(handle);

    let lastFrame = null;
    interactor.onRenderEvent(() => {
      lastFrame = readCenterPixel(view);
    });
    widgetManager.delete();
    expect(lastFrame).toEqual(background);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__).each(Object.keys(CaptureOn))(
  'removes widgets from a view that was deleted first, capturing on %s',
  async (captureOn) => {
    const gc = testUtils.createGarbageCollector();
    const { genericRenderWindow, interactor, widgetManager, addHandle } =
      createWidgetView(gc, { captureOn: CaptureOn[captureOn] });
    const { widget, viewWidget } = addHandle([0, 0, 0]);
    // settle the capture that setting the renderer started
    await widgetManager.getSelectedDataForXY(0, 0);
    widgetManager.grabFocus(widget);

    genericRenderWindow.delete();
    widgetManager.removeWidget(widget);

    expect(viewWidget.isDeleted()).toBe(true);
    expect(interactor.isAnimating()).toBe(false);
    widgetManager.delete();
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'removes a widget whose factory was deleted first',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { interactor, widgetManager, addHandle, hover, interactions } =
      createWidgetView(gc);
    const removed = addHandle([-0.5, 0, 0]);
    const other = addHandle([0.5, 0, 0]);
    await interactions.dragged(removed);

    removed.widget.delete();
    widgetManager.removeWidget(removed.widget);

    expect(removed.viewWidget.isDeleted()).toBe(true);
    expect(interactor.isAnimating()).toBe(false);
    await hover(other);
    widgetManager.delete();
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'removeWidget() releases the focus with the method of a subclass',
  () => {
    const gc = testUtils.createGarbageCollector();
    let releases = 0;
    const newManager = macro.newInstance((publicAPI, model, initialValues) => {
      vtkWidgetManager.extend(publicAPI, model, initialValues);
      const { releaseFocus } = publicAPI;
      publicAPI.releaseFocus = () => {
        releases += 1;
        releaseFocus();
      };
    });
    const { widgetManager, addHandle } = createWidgetView(gc, {}, newManager);
    const { widget } = addHandle([0, 0, 0]);
    widgetManager.grabFocus(widget);
    widgetManager.removeWidget(widget);
    expect(releases).toBe(1);

    widgetManager.delete();
    gc.releaseResources();
  }
);
