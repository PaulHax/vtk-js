import { expect, it, onTestFinished, vi } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkConeSource from 'vtk.js/Sources/Filters/Sources/ConeSource';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkWebGPUConfiguration from 'vtk.js/Sources/Rendering/WebGPU/Configuration';
import vtkWebGPURenderWindow from 'vtk.js/Sources/Rendering/WebGPU/RenderWindow';

function createConeScene(gc, viewValues = {}) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  renderer.setBackground(0.1, 0.2, 0.3);

  const source = gc.registerResource(vtkConeSource.newInstance());
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(source.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  renderer.addActor(actor);
  renderer.resetCamera();

  const view = gc.registerResource(
    renderWindow.newAPISpecificView('WebGPU', viewValues)
  );
  view.setContainer(testUtils.createRenderContainer(gc, 64));
  renderWindow.addView(view);
  view.setSize(64, 64);

  return { renderWindow, renderer, view };
}

function countInitializedEvents(view) {
  let count = 0;
  view.onInitialized(() => {
    count += 1;
  });
  return () => count;
}

function renderAndCapture(renderWindow, view) {
  const capture = view.captureNextImage();
  renderWindow.render();
  return capture;
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU render window fires the initialized event once across renders',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderWindow, view } = createConeScene(gc);
    const initializedCount = countInitializedEvents(view);

    try {
      await renderAndCapture(renderWindow, view);
      await renderAndCapture(renderWindow, view);
      await renderAndCapture(renderWindow, view);

      expect(initializedCount()).toBe(1);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU render window ignores an initialization superseded by a release',
  async () => {
    const gc = testUtils.createGarbageCollector();
    // A configuration the view does not own survives the release, so the
    // superseded attempt still acquires a device.
    const configuration = vtkWebGPUConfiguration.newInstance();
    const { renderWindow, view } = createConeScene(gc, {
      webGPUConfiguration: configuration,
    });
    const initializedCount = countInitializedEvents(view);

    try {
      renderWindow.render();
      view.releaseGraphicsResources();
      expect(await renderAndCapture(renderWindow, view)).toBeTruthy();

      expect(initializedCount()).toBe(1);
    } finally {
      gc.releaseResources();
      configuration.finalize();
      configuration.delete();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU render window reports a failed initialization and recovers',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderWindow, view } = createConeScene(gc);
    const initializedCount = countInitializedEvents(view);

    const requestAdapter = vi
      .spyOn(navigator.gpu, 'requestAdapter')
      .mockResolvedValue(null);

    try {
      renderWindow.render();
      renderWindow.render();
      expect(await view.initialize()).toBe(false);
      expect(requestAdapter).toHaveBeenCalledTimes(1);
      expect(initializedCount()).toBe(0);
      expect(view.getInitialized()).toBe(false);

      requestAdapter.mockRestore();

      expect(await renderAndCapture(renderWindow, view)).toBeTruthy();
      expect(initializedCount()).toBe(1);
    } finally {
      vi.restoreAllMocks();
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU hardware selection resolves when initialization fails',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, view } = createConeScene(gc);

    vi.spyOn(navigator.gpu, 'requestAdapter').mockResolvedValue(null);

    try {
      const selector = gc.registerResource(view.createSelector());
      expect(await selector.getSourceDataAsync(renderer)).toBe(false);
    } finally {
      vi.restoreAllMocks();
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'discards a pending shared context and queued render on release',
  async () => {
    const configuration = vtkWebGPUConfiguration.newInstance();
    const view = vtkWebGPURenderWindow.newInstance({
      webGPUConfiguration: configuration,
    });
    onTestFinished(() => {
      view.delete();
      configuration.finalize();
      configuration.delete();
    });
    expect(await configuration.initialize()).toBe(true);
    const context = view.create3DContextAsync();
    view.releaseGraphicsResources();
    expect(await context).toBe(false);
    expect(view.getDevice()).toBeNull();
    expect(view.getContext()).toBeNull();

    const initialized = vi.fn();
    const traverse = vi.fn();
    view.onInitialized(initialized);
    view.setRenderPasses([{ traverse }]);
    view.traverseAllPasses();
    view.releaseGraphicsResources();
    const restored = new Promise((resolve) => view.onInitialized(resolve));
    view.initialize();
    await restored;
    expect(initialized).toHaveBeenCalledOnce();
    expect(traverse).not.toHaveBeenCalled();

    view.releaseGraphicsResources();
    const ready = new Promise((resolve) => view.onInitialized(resolve));
    view.traverseAllPasses();
    view.traverseAllPasses();
    await ready;
    expect(initialized).toHaveBeenCalledTimes(2);
    expect(traverse).toHaveBeenCalledOnce();
  }
);

it('deletes an owned WebGPU configuration with its view', () => {
  const view = vtkWebGPURenderWindow.newInstance();
  const configuration = view.getWebGPUConfiguration();
  view.delete();
  expect(configuration.isDeleted()).toBe(true);
});

it('releases render passes once when detaching and deleting a view', () => {
  const view = vtkWebGPURenderWindow.newInstance();
  const release = vi.fn();
  view.setRenderPasses([{ releaseGraphicsResources: release }]);
  view.releaseGraphicsResources();
  view.delete();
  expect(release).toHaveBeenCalledOnce();
  expect(() => view.delete()).not.toThrow();
});

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'reports failure when the canvas already has a 2D context',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { view } = createConeScene(gc);
    const initializedCount = countInitializedEvents(view);
    try {
      expect(view.getCanvas().getContext('2d')).toBeTruthy();
      expect(await view.initialize()).toBe(false);
      expect(initializedCount()).toBe(0);
      expect(view.getInitialized()).toBe(false);
      expect(view.getDevice()).toBeNull();
    } finally {
      gc.releaseResources();
    }
  }
);
