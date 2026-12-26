import { expect, it, vi } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import 'vtk.js/Sources/Rendering/Profiles/Geometry';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkSphereSource from 'vtk.js/Sources/Filters/Sources/SphereSource';
import vtkViewProxy from 'vtk.js/Sources/Proxy/Core/ViewProxy';

// Resize observations are delivered after animation frame callbacks, so two
// frames guarantee any pending observation has run.
const nextFrames = () =>
  new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });

// Timeouts of the same delay run in order, so the ones already set have run.
const pendingTimeouts = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

function createContainer(gc) {
  const container = gc.registerDOMElement(document.createElement('div'));
  container.style.width = '200px';
  container.style.height = '250px';
  document.body.appendChild(container);
  return container;
}

function createRedSphere(gc, center) {
  const source = gc.registerResource(vtkSphereSource.newInstance({ center }));
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(source.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setColor(1, 0, 0);
  actor.getProperty().setLighting(false);
  return actor;
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test vtkViewProxy draws a resized view once, before the browser paints it',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const container = createContainer(gc);

    const proxy = gc.registerResource(
      vtkViewProxy.newInstance({ orientation: -1 })
    );
    proxy.setOrientationAxesVisibility(false);
    // Only the camera reset of the first render brings the sphere into view.
    proxy.addRepresentation(createRedSphere(gc, [50, 60, 70]));
    proxy.setContainer(container);

    let background = [0, 0, 1];
    const resizeObserver = new ResizeObserver(() => {
      proxy.resize();
      proxy.setBackground(background);
    });
    resizeObserver.observe(container);

    // Observers run in creation order, and the browser paints after the last
    // one, so this one sees the canvas the browser is about to paint.
    const view = proxy.getRenderWindow().getViews()[0];
    const painted = [];
    const paintObserver = new ResizeObserver(() => {
      const readRGB = (x, y) =>
        Array.from(view.getPixelData(x, y, x, y).subarray(0, 3));
      const [width, height] = view.getSize();
      painted.push({
        center: readRGB(Math.floor(width / 2), Math.floor(height / 2)),
        corner: readRGB(0, 0),
      });
    });
    paintObserver.observe(container);
    paintObserver.observe(view.getCanvas());
    await nextFrames();
    expect(
      painted.at(-1),
      'The first size is drawn with a reset camera'
    ).toEqual({ center: [255, 0, 0], corner: [0, 0, 255] });

    await pendingTimeouts();
    let renderCount = 0;
    const renderSub = proxy.getInteractor().onRenderEvent(() => {
      renderCount++;
    });
    background = [0, 1, 0];
    container.style.width = '400px';
    await nextFrames();
    await pendingTimeouts();
    renderSub.unsubscribe();
    resizeObserver.disconnect();
    paintObserver.disconnect();

    expect(
      painted.at(-1),
      'A new size is drawn with the changes made after resize()'
    ).toEqual({ center: [255, 0, 0], corner: [0, 255, 0] });
    expect(renderCount, 'A new size is drawn once').toBe(1);

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test vtkViewProxy drops the renders still queued when it is deleted',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const errors = [];
    const onError = (event) => errors.push(event.message);
    window.addEventListener('error', onError);

    const proxy = vtkViewProxy.newInstance();
    proxy.setContainer(createContainer(gc));
    proxy.resize();
    proxy.renderLater();
    proxy.delete();
    await pendingTimeouts();
    window.removeEventListener('error', onError);

    expect(errors).toEqual([]);

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test vtkViewProxy opens no image of a view that was deleted before',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);

    const proxy = vtkViewProxy.newInstance();
    proxy.setContainer(createContainer(gc));
    const opened = proxy.openCaptureImage();
    proxy.delete();
    await opened;
    await pendingTimeouts();
    expect(open).not.toHaveBeenCalled();

    open.mockRestore();
    gc.releaseResources();
  }
);
