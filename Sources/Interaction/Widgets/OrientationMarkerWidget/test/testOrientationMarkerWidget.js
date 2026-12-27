import { expect, it } from 'vitest';
import { page } from 'vitest/browser';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import macro from 'vtk.js/Sources/macros';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindowInteractor from 'vtk.js/Sources/Rendering/Core/RenderWindowInteractor';
import vtkAxesActor from 'vtk.js/Sources/Rendering/Core/AxesActor';
import vtkOrientationMarkerWidget from 'vtk.js/Sources/Interaction/Widgets/OrientationMarkerWidget';
import testUtils, { centerPixel } from 'vtk.js/Sources/Testing/testUtils';
import vtkGenericRenderWindow from 'vtk.js/Sources/Rendering/Misc/GenericRenderWindow';

function createWindow(gc) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  gc.push(() => container.remove());

  const renderWindow = vtkRenderWindow.newInstance();
  const renderer = vtkRenderer.newInstance();
  renderWindow.addRenderer(renderer);
  const view = renderWindow.newAPISpecificView();
  view.setContainer(container);
  view.setSize(100, 100);
  renderWindow.addView(view);
  gc.push(() => view.delete());
  return { renderWindow, renderer, view };
}

it('setEnabled(false) removes the marker renderer from its own window', () => {
  const gc = [];
  const main = createWindow(gc);
  const other = createWindow(gc);

  const interactor = vtkRenderWindowInteractor.newInstance();
  interactor.setView(main.view);
  interactor.initialize();

  const widget = vtkOrientationMarkerWidget.newInstance({
    actor: vtkAxesActor.newInstance(),
    interactor,
    parentRenderer: other.renderer,
  });

  widget.setEnabled(true);
  expect(other.renderWindow.getRenderers().length).toBe(2);
  expect(main.renderWindow.getRenderers().length).toBe(1);

  widget.setEnabled(false);
  expect(other.renderWindow.getRenderers().length).toBe(1);
  expect(main.renderWindow.getRenderers().length).toBe(1);

  widget.delete();
  interactor.delete();
  gc.reverse().forEach((fn) => fn());
});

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

    expect(renderedViewports).not.toEqual([]);
    renderedViewports.forEach((viewport) =>
      expectViewport(viewport, [0, 0, 0.1, 0.2])
    );

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test vtkOrientationMarkerWidget draws a view that the application only resizes',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { grw, interactor, widget } = createViewWithMarker(gc);
    const view = grw.getApiSpecificRenderWindow();
    widget.setEnabled(true);
    await nextFrames();

    // The capture settles inside the render that draws it.
    const captured = view.captureNextImage();
    view.setSize(400, 200);
    await nextFrames();
    const drawn = await Promise.race([captured, null]);
    expectViewport(widget.getRenderer().getViewport(), [0, 0, 0.1, 0.2]);

    const expected = view.captureNextImage();
    interactor.render();
    expect(drawn).toBe(await expected);

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test vtkOrientationMarkerWidget draws a view that rendered nothing at its new size',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { grw, interactor, widget } = createViewWithMarker(gc);
    const view = grw.getApiSpecificRenderWindow();
    grw.getRenderer().setBackground(1, 0, 0);
    widget.setEnabled(true);
    await nextFrames();

    // The interactor sends its render event also while it does not render.
    interactor.setEnableRender(false);
    view.setSize(400, 200);
    interactor.render();
    interactor.setEnableRender(true);
    await nextFrames();

    const screenshot = await page.screenshot({
      element: view.getCanvas(),
      save: false,
    });
    const image = await testUtils.getImageDataFromURI(
      `data:image/png;base64,${screenshot}`
    );
    const [red, green, blue] = centerPixel(image);
    expect(red).toBeGreaterThan(240);
    expect(green + blue).toBeLessThan(20);

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test vtkOrientationMarkerWidget draws the view when only the box of its canvas changes',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { grw, interactor, widget } = createViewWithMarker(gc);
    widget.setEnabled(true);
    grw.getApiSpecificRenderWindow().setSize(400, 200);
    interactor.render();
    await nextFrames();

    let renderCount = 0;
    interactor.onRenderEvent(() => {
      renderCount++;
    });
    grw.getApiSpecificRenderWindow().getCanvas().style.width = '50px';
    await nextFrames();
    expect(renderCount).toBe(1);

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
  'Test vtkOrientationMarkerWidget leaves the marker where the application placed it',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { grw, interactor, widget } = createViewWithMarker(gc);
    const renderer = grw.getRenderer();
    widget.setEnabled(true);
    widget.getRenderer().setViewport(0.4, 0.4, 0.6, 0.6);
    renderer.setViewport(0, 0, 0.5, 1);
    expectViewport(widget.getRenderer().getViewport(), [0.4, 0.4, 0.6, 0.6]);
    widget.setEnabled(false);

    const newOwnWidget = macro.newInstance((publicAPI, model, values) => {
      vtkOrientationMarkerWidget.extend(publicAPI, model, values);
      publicAPI.updateViewport = () => {
        publicAPI.getRenderer().setViewport(0.7, 0.7, 0.9, 0.9);
        interactor.render();
      };
    });
    const ownWidget = gc.registerResource(
      newOwnWidget({ actor: vtkAxesActor.newInstance(), interactor })
    );
    ownWidget.setEnabled(true);
    ownWidget.updateViewport();
    grw.getApiSpecificRenderWindow().setSize(400, 200);
    expectViewport(ownWidget.getRenderer().getViewport(), [0.7, 0.7, 0.9, 0.9]);

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test vtkOrientationMarkerWidget lets a view change that has no interactor or no size',
  () => {
    const gc = [];
    const { renderer, view } = createWindow(gc);
    const interactor = vtkRenderWindowInteractor.newInstance();
    interactor.setView(view);
    interactor.initialize();
    const widget = vtkOrientationMarkerWidget.newInstance({
      actor: vtkAxesActor.newInstance(),
      interactor,
    });
    widget.setEnabled(true);
    const viewport = widget.getRenderer().getViewport();
    view.setSize(0, 0);
    expect(widget.getRenderer().getViewport()).toEqual(viewport);

    interactor.delete();
    expect(() => {
      view.setSize(200, 100);
      renderer.setViewport(0, 0, 0.5, 1);
    }).not.toThrow();

    widget.delete();
    gc.reverse().forEach((fn) => fn());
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

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test vtkOrientationMarkerWidget stays in its corner when it is enabled in a view without a size',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { grw, interactor, widget } = createViewWithMarker(gc);
    const view = grw.getApiSpecificRenderWindow();
    view.setSize(0, 0);
    widget.setEnabled(true);
    await nextFrames();

    view.setSize(400, 200);
    interactor.render();
    expectViewport(widget.getRenderer().getViewport(), [0, 0, 0.1, 0.2]);

    gc.releaseResources();
  }
);
