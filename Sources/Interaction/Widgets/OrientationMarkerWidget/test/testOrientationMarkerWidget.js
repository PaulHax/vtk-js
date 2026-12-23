import { expect, it } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkAxesActor from 'vtk.js/Sources/Rendering/Core/AxesActor';
import vtkGenericRenderWindow from 'vtk.js/Sources/Rendering/Misc/GenericRenderWindow';
import vtkOrientationMarkerWidget from 'vtk.js/Sources/Interaction/Widgets/OrientationMarkerWidget';

// Resize observations are delivered after animation frame callbacks, so two
// frames guarantee any pending observation has run.
const nextFrames = () =>
  new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });

// A square view with a marker that is not enabled yet. Without pixel clamps the
// marker takes a fifth of the parent viewport whatever the device pixel ratio.
function createViewWithMarker(gc, markerValues) {
  const container = gc.registerDOMElement(document.createElement('div'));
  container.style.width = '300px';
  container.style.height = '300px';
  document.body.appendChild(container);

  const grw = gc.registerResource(
    vtkGenericRenderWindow.newInstance({ listenWindowResize: false })
  );
  grw.setContainer(container);
  grw.resize();

  const interactor = grw.getInteractor();
  const widget = gc.registerResource(
    vtkOrientationMarkerWidget.newInstance({
      actor: vtkAxesActor.newInstance(),
      interactor,
      minPixelSize: 0,
      maxPixelSize: Number.MAX_VALUE,
      ...markerValues,
    })
  );
  return { container, grw, interactor, widget };
}

function expectViewport(actual, expected) {
  expect(actual.length).toBe(4);
  actual.forEach((value, i) => expect(value).toBeCloseTo(expected[i]));
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test vtkOrientationMarkerWidget fits the marker before the resized view renders',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { container, grw, interactor, widget } = createViewWithMarker(gc);
    widget.setEnabled(true);
    interactor.render();
    await nextFrames();

    const renderedViewports = [];
    const renderSub = interactor.onRenderEvent(() => {
      renderedViewports.push(widget.getRenderer().getViewport());
    });

    container.style.width = '400px';
    container.style.height = '200px';
    grw.resize();
    await nextFrames();
    renderSub.unsubscribe();

    expect(renderedViewports.length, 'Resizing renders the view once').toBe(1);
    expectViewport(renderedViewports[0], [0, 0, 0.1, 0.2]);

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test vtkOrientationMarkerWidget follows the viewport of its parent renderer',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { grw, interactor, widget } = createViewWithMarker(gc, {
      interactiveRenderer: true,
    });
    const renderer = grw.getRenderer();
    const markerRenderer = widget.getRenderer();
    widget.setEnabled(true);

    let renderCount = 0;
    const renderSub = interactor.onRenderEvent(() => {
      renderCount++;
    });
    // Applications lay out their renderers once the view has its new size.
    grw.getApiSpecificRenderWindow().setSize(800, 400);
    renderer.setViewport(0.5, 0, 1, 1);
    expectViewport(markerRenderer.getViewport(), [0.5, 0, 0.6, 0.2]);

    // The marker is the current renderer while the pointer is over it.
    interactor.setCurrentRenderer(markerRenderer);
    renderer.setBackground(1, 0, 0);
    expectViewport(markerRenderer.getViewport(), [0.5, 0, 0.6, 0.2]);
    expect(renderCount, 'The application renders').toBe(0);

    renderSub.unsubscribe();
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test vtkOrientationMarkerWidget fits the marker before earlier resize listeners render',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { grw, interactor, widget } = createViewWithMarker(gc);
    const view = grw.getApiSpecificRenderWindow();
    view.onWindowResizeEvent(() => interactor.render());
    widget.setEnabled(true);

    const renderedViewports = [];
    interactor.onRenderEvent(() => {
      renderedViewports.push(widget.getRenderer().getViewport());
    });
    view.setSize(400, 200);

    expect(renderedViewports.length).toBe(1);
    expectViewport(renderedViewports[0], [0, 0, 0.1, 0.2]);

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test vtkOrientationMarkerWidget stops fitting the marker once disabled or deleted',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { grw, widget } = createViewWithMarker(gc);
    const view = grw.getApiSpecificRenderWindow();
    const renderer = grw.getRenderer();

    widget.setEnabled(true);
    view.setSize(400, 200);
    widget.setEnabled(false);
    view.setSize(200, 200);
    renderer.setViewport(0.5, 0, 1, 1);
    expectViewport(widget.getRenderer().getViewport(), [0, 0, 0.1, 0.2]);

    widget.setEnabled(true);
    widget.delete();
    expect(() => {
      view.setSize(100, 100);
      renderer.setViewport(0, 0, 1, 1);
    }).not.toThrow();

    gc.releaseResources();
  }
);
