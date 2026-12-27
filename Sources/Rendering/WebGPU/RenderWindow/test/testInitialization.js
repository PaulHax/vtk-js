import { expect, it, onTestFinished, vi } from 'vitest';
import { page } from 'vitest/browser';
import macro from 'vtk.js/Sources/macros';
import { allowLogs } from 'vtk.js/Sources/Testing/logging';
import testUtils, { centerPixel } from 'vtk.js/Sources/Testing/testUtils';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkConeSource from 'vtk.js/Sources/Filters/Sources/ConeSource';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkRenderPass from 'vtk.js/Sources/Rendering/SceneGraph/RenderPass';
import vtkWebGPUConfiguration from 'vtk.js/Sources/Rendering/WebGPU/Configuration';
import vtkWebGPUConvolution2DPass from 'vtk.js/Sources/Rendering/WebGPU/Convolution2DPass';
import vtkWebGPUDevice from 'vtk.js/Sources/Rendering/WebGPU/Device';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import vtkWebGPURenderWindow from 'vtk.js/Sources/Rendering/WebGPU/RenderWindow';
import vtkWebGPUVolumePass from 'vtk.js/Sources/Rendering/WebGPU/VolumePass';
import { FieldAssociations } from 'vtk.js/Sources/Common/DataModel/DataSet/Constants';

// Makes the next initialization fail, as in a browser without an adapter.
function mockMissingAdapter() {
  allowLogs('error', /Failed to acquire a WebGPU adapter/);
  allowLogs('error', /WebGPU initialization failed/);
  return vi.spyOn(navigator.gpu, 'requestAdapter').mockResolvedValue(null);
}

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

  return { renderWindow, renderer, view, actor };
}

// Shows the render window with a view class of an application.
function replaceView(gc, renderWindow, replaceMethods) {
  const newView = macro.newInstance((publicAPI, model, initialValues) => {
    vtkWebGPURenderWindow.extend(publicAPI, model, initialValues);
    replaceMethods(publicAPI, model);
  });
  renderWindow.getViews().forEach(renderWindow.removeView);
  const view = gc.registerResource(newView());
  view.setRenderable(renderWindow);
  view.setContainer(testUtils.createRenderContainer(gc, 64));
  renderWindow.addView(view);
  view.setSize(64, 64);
  return view;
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

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  ['the next frame', ({ renderWindow }) => renderWindow.render()],
  ['the next initialize()', ({ view }) => view.initialize()],
])(
  'WebGPU render window calls a callback registered when it is ready after %s',
  async (name, act) => {
    const gc = testUtils.createGarbageCollector();
    const scene = createConeScene(gc);
    const { renderWindow, view } = scene;
    const initializedCount = countInitializedEvents(view);

    try {
      await renderAndCapture(renderWindow, view);

      const lateCount = countInitializedEvents(view);
      const unsubscribed = vi.fn();
      view.onInitialized(unsubscribed).unsubscribe();
      const called = new Promise((resolve) => {
        view.onInitialized(resolve);
      });
      act(scene);
      expect(lateCount()).toBe(0);
      await called;
      expect(lateCount()).toBe(1);

      await renderAndCapture(renderWindow, view);
      await renderAndCapture(renderWindow, view);
      expect(lateCount()).toBe(1);
      expect(initializedCount()).toBe(1);
      expect(unsubscribed).not.toHaveBeenCalled();

      view.releaseGraphicsResources();
      expect(await view.initialize()).toBe(true);
      expect(lateCount()).toBe(2);
      expect(initializedCount()).toBe(2);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU render window stays ready when a late callback throws',
  async () => {
    const view = vtkWebGPURenderWindow.newInstance();
    onTestFinished(() => view.delete());
    expect(await view.initialize()).toBe(true);

    view.onInitialized(() => {
      throw new Error('late failure');
    });
    allowLogs('error', /initialized event failed: late failure/);
    expect(await view.initialize()).toBe(true);
    expect(view.getInitialized()).toBe(true);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU render window draws a frame after the callbacks registered before it',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderWindow, renderer, view } = createConeScene(gc);
    const drawn = [];
    view.setRenderPasses([
      ...view.getRenderPasses(),
      { traverse: () => drawn.push(renderer.getBackground()[1]) },
    ]);

    try {
      renderer.setBackground(0, 0, 0);
      renderWindow.render();
      renderWindow.render();
      view.onInitialized(() => renderer.setBackground(0, 1, 0));
      renderWindow.render();
      renderWindow.render();
      expect(await view.initialize()).toBe(true);
      expect(drawn).toEqual([0, 1]);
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
  'WebGPU render window draws with a device that a view class makes',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderWindow } = createConeScene(gc);
    const device = vtkWebGPUDevice.newInstance();
    const view = replaceView(gc, renderWindow, (publicAPI, model) => {
      publicAPI.create3DContextAsync = async () => {
        await model.webGPUConfiguration.initialize();
        device.initialize(model.webGPUConfiguration.getDevice());
        model.device = device;
        model.deviceGeneration += 1;
        model.context = model.canvas.getContext('webgpu');
        return true;
      };
    });

    try {
      const image = await renderAndCapture(renderWindow, view);
      expect(view.getDevice()).toBe(device);
      const [red, green, blue] = centerPixel(
        await testUtils.getImageDataFromURI(image)
      );
      // The gray cone and not the blue background
      expect(red).toBeGreaterThan(0);
      expect([green, blue]).toEqual([red, red]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU render window reports a failed initialization and recovers',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderWindow, view } = createConeScene(gc);
    const initializedCount = countInitializedEvents(view);

    const requestAdapter = mockMissingAdapter();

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

    mockMissingAdapter();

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
  'WebGPU hardware selection waits for a view class that returns no promise',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderWindow, renderer, actor } = createConeScene(gc);
    const view = replaceView(gc, renderWindow, (publicAPI) => {
      const { initialize } = publicAPI;
      publicAPI.initialize = () => {
        initialize();
      };
    });

    try {
      const selector = gc.registerResource(view.createSelector());
      selector.setFieldAssociation(FieldAssociations.FIELD_ASSOCIATION_CELLS);
      renderWindow.render();
      const selection = await selector.selectAsync(renderer, 32, 32, 32, 32);
      expect(selection[0].getProperties().prop).toBe(actor);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'discards a pending shared context on release but keeps the queued render',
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
    expect(await view.initialize()).toBe(true);
    expect(initialized).toHaveBeenCalledOnce();
    expect(traverse).toHaveBeenCalledOnce();

    view.releaseGraphicsResources();
    view.traverseAllPasses();
    view.traverseAllPasses();
    expect(await view.initialize()).toBe(true);
    expect(initialized).toHaveBeenCalledTimes(2);
    expect(traverse).toHaveBeenCalledTimes(2);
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

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  [
    'its render pass',
    () => {
      const pass = vtkWebGPUConvolution2DPass.newInstance();
      return { pass, deleteFirst: pass };
    },
  ],
  [
    'a delegate of its render pass',
    () => {
      const delegate = vtkRenderPass.newInstance();
      const pass = vtkWebGPUConvolution2DPass.newInstance({
        delegates: [delegate],
      });
      return { pass, deleteFirst: delegate };
    },
  ],
  [
    'the volume pass of its forward pass',
    () => {
      const volumePass = vtkWebGPUVolumePass.newInstance();
      const pass = vtkWebGPUForwardPass.newInstance({ volumePass });
      return { pass, deleteFirst: volumePass };
    },
  ],
])('deletes a view and its device after %s', async (name, createPass) => {
  const { pass, deleteFirst } = createPass();
  const view = vtkWebGPURenderWindow.newInstance();
  view.setRenderPasses([pass]);
  expect(await view.initialize()).toBe(true);
  const device = view.getDevice().getHandle();

  deleteFirst.delete();
  view.delete();

  expect(view.isDeleted()).toBe(true);
  expect((await device.lost).reason).toBe('destroyed');
});

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'deletes a view when a view node of the application fails to release',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderWindow, renderer, view } = createConeScene(gc);
    await renderAndCapture(renderWindow, view);
    const device = view.getDevice().getHandle();

    const releasedDevices = [];
    view
      .getViewNodeFor(renderer)
      .getChildrenByReference()
      .push({
        releaseGraphicsResources(releasedView) {
          releasedDevices.push(releasedView.getDevice().getHandle());
          throw new Error('release failure');
        },
        delete() {},
      });

    allowLogs('error', /WebGPU release failed: release failure/);
    view.delete();
    expect(releasedDevices).toEqual([device]);
    expect(view.isDeleted()).toBe(true);
    expect((await device.lost).reason).toBe('destroyed');
    gc.releaseResources();
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'leaves a render pass that two views share usable when one is deleted',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const webGPUConfiguration = gc.registerResource(
      vtkWebGPUConfiguration.newInstance()
    );
    const first = createConeScene(gc, { webGPUConfiguration });
    const second = createConeScene(gc, { webGPUConfiguration });
    expect(first.view.getRenderPasses()[0]).not.toBe(
      second.view.getRenderPasses()[0]
    );
    second.view.setRenderPasses(first.view.getRenderPasses());

    try {
      await renderAndCapture(first.renderWindow, first.view);
      await renderAndCapture(second.renderWindow, second.view);
      const expected = await second.view.getPixelsAsync();
      first.view.delete();
      const { colorValues } = await second.view.getPixelsAsync();
      expect(colorValues).toEqual(expected.colorValues);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'keeps the last picture on the canvas of a deleted view',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderWindow, renderer, view, actor } = createConeScene(gc);
    actor.setVisibility(false);
    renderer.setBackground(0, 1, 0);
    const element = view.getContainer();
    const readPage = async () => {
      const image = await page.screenshot({ element, save: false });
      return centerPixel(
        await testUtils.getImageDataFromURI(`data:image/png;base64,${image}`)
      );
    };

    try {
      await renderAndCapture(renderWindow, view);
      expect(await readPage()).toEqual([0, 255, 0, 255]);
      view.delete();
      expect(await readPage()).toEqual([0, 255, 0, 255]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'draws into a canvas that a running view was given',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderWindow, renderer, view, actor } = createConeScene(gc);
    actor.setVisibility(false);

    try {
      await renderAndCapture(renderWindow, view);
      const canvas = document.createElement('canvas');
      canvas.width = 64;
      canvas.height = 64;
      view.setCanvas(canvas);
      renderer.setBackground(0, 1, 0);
      renderWindow.render();
      const copy = document.createElement('canvas').getContext('2d');
      copy.drawImage(canvas, 0, 0);
      expect([...copy.getImageData(32, 32, 1, 1).data]).toEqual([
        0, 255, 0, 255,
      ]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'reports failure when the canvas already has a 2D context',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { view } = createConeScene(gc);
    const initializedCount = countInitializedEvents(view);
    try {
      expect(view.getCanvas().getContext('2d')).toBeTruthy();
      allowLogs('error', /Failed to acquire a WebGPU canvas context/);
      expect(await view.initialize()).toBe(false);
      expect(initializedCount()).toBe(0);
      expect(view.getInitialized()).toBe(false);
      expect(view.getDevice()).toBeNull();
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU hardware selection captures an initialized view during the call',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderWindow, renderer, view, actor } = createConeScene(gc);

    try {
      await renderAndCapture(renderWindow, view);
      const selector = gc.registerResource(view.createSelector());
      selector.setFieldAssociation(FieldAssociations.FIELD_ASSOCIATION_CELLS);

      const visible = selector.selectAsync(renderer, 32, 32, 32, 32);
      actor.setVisibility(false);
      const hidden = selector.selectAsync(renderer, 32, 32, 32, 32);
      actor.setVisibility(true);

      expect((await visible)[0].getProperties().prop).toBe(actor);
      expect(await hidden).toEqual([]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'draws the renders of a failed initialization once after the next one',
  async () => {
    const view = vtkWebGPURenderWindow.newInstance();
    onTestFinished(() => {
      vi.restoreAllMocks();
      view.delete();
    });
    const traverse = vi.fn();
    view.setRenderPasses([{ traverse }]);

    const requestAdapter = mockMissingAdapter();
    view.traverseAllPasses();
    view.traverseAllPasses();
    expect(await view.initialize()).toBe(false);
    requestAdapter.mockRestore();

    expect(traverse).not.toHaveBeenCalled();
    expect(await view.initialize()).toBe(true);
    expect(traverse).toHaveBeenCalledOnce();
    view.traverseAllPasses();
    expect(traverse).toHaveBeenCalledTimes(2);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'stays initialized when the queued render or a late failure throws',
  async () => {
    const view = vtkWebGPURenderWindow.newInstance();
    onTestFinished(() => view.delete());
    const traverse = vi.fn().mockImplementationOnce(() => {
      throw new Error('render failure');
    });
    view.setRenderPasses([{ traverse }]);

    allowLogs('error', /WebGPU render failed: render failure/);
    view.traverseAllPasses();
    const later = vi.fn();
    view.onInitialized(later);
    expect(await view.initialize()).toBe(true);
    expect(traverse).toHaveBeenCalledOnce();
    expect(later).toHaveBeenCalledOnce();
    expect(view.getInitialized()).toBe(true);

    // A listener may throw anything: the promise still does not reject.
    view.releaseGraphicsResources();
    const subscription = view.onInitialized(() => {
      // eslint-disable-next-line no-throw-literal
      throw undefined;
    });
    allowLogs('error', /WebGPU initialization failed/);
    expect(await view.initialize()).toBe(false);
    subscription.unsubscribe();
    expect(await view.initialize()).toBe(true);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'recovers from a device loss with one initialization and one render',
  async () => {
    const view = vtkWebGPURenderWindow.newInstance();
    onTestFinished(() => view.delete());
    const initialized = vi.fn();
    const traverse = vi.fn();
    view.onInitialized(initialized);
    view.setRenderPasses([{ traverse }]);
    expect(await view.initialize()).toBe(true);
    const lostDevice = view.getDevice().getHandle();

    allowLogs('warn', /WebGPU device lost/);
    view
      .getDevice()
      .invokeDeviceLost({ info: { reason: 'unknown', message: 'simulated' } });
    expect(view.getInitialized()).toBe(false);
    await vi.waitFor(() => expect(view.getInitialized()).toBe(true));

    expect(view.getDevice().getHandle()).not.toBe(lostDevice);
    expect(initialized).toHaveBeenCalledTimes(2);
    expect(traverse).toHaveBeenCalledOnce();
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'draws with the configuration that a device loss listener sets',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderWindow, view } = createConeScene(gc);
    const expected = await renderAndCapture(renderWindow, view);
    const replacement = vtkWebGPUConfiguration.newInstance();
    onTestFinished(() => {
      replacement.finalize();
      replacement.delete();
    });
    view.onDeviceLost(() => view.setWebGPUConfiguration(replacement));

    allowLogs('warn', /WebGPU device lost/);
    const capture = view.captureNextImage();
    view
      .getDevice()
      .invokeDeviceLost({ info: { reason: 'unknown', message: 'simulated' } });
    expect(await capture).toBe(expected);
    expect(view.getDevice().getHandle()).toBe(replacement.getDevice());
    gc.releaseResources();
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'resolves a pending initialization to false when the view is deleted',
  async () => {
    const configuration = vtkWebGPUConfiguration.newInstance();
    const view = vtkWebGPURenderWindow.newInstance({
      webGPUConfiguration: configuration,
    });
    onTestFinished(() => {
      configuration.finalize();
      configuration.delete();
    });
    const initialized = vi.fn();
    const traverse = vi.fn();
    view.onInitialized(initialized);
    view.setRenderPasses([{ traverse }]);

    view.traverseAllPasses();
    const pending = view.initialize();
    view.delete();

    expect(await pending).toBe(false);
    expect(await view.initialize()).toBe(false);
    expect(configuration.isInitialized()).toBe(true);
    expect(initialized).not.toHaveBeenCalled();
    expect(traverse).not.toHaveBeenCalled();
  }
);
