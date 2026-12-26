import { expect, it, onTestFinished } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkConeSource from 'vtk.js/Sources/Filters/Sources/ConeSource';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkSphereSource from 'vtk.js/Sources/Filters/Sources/SphereSource';
import vtkWebGPUConfiguration from 'vtk.js/Sources/Rendering/WebGPU/Configuration';
import { replaceDevice } from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';

function addActor(gc, renderer, source, opacity) {
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(source.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setOpacity(opacity);
  renderer.addActor(actor);
}

// Resolves to null when the browser offers no WebGPU device.
async function createScene({ translucent = false, configuration }) {
  if (!(await configuration.initialize())) {
    return null;
  }
  const gc = testUtils.createGarbageCollector();
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);

  addActor(
    gc,
    renderer,
    gc.registerResource(vtkConeSource.newInstance({ resolution: 60 })),
    1
  );
  if (translucent) {
    addActor(
      gc,
      renderer,
      gc.registerResource(
        vtkSphereSource.newInstance({ radius: 0.35, center: [0.3, 0.3, 0] })
      ),
      0.5
    );
  }

  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setWebGPUConfiguration(configuration);
  view.setContainer(testUtils.createRenderContainer(gc));
  renderWindow.addView(view);
  view.setSize(200, 200);
  renderer.resetCamera();

  const initialized = new Promise((resolve) => {
    const subscription = view.onInitialized(() => {
      subscription.unsubscribe();
      resolve();
    });
  });
  view.initialize();
  await initialized;
  return { renderWindow, view, timer: view.getFrameTimer() };
}

function createConfiguration(initialValues) {
  const configuration = vtkWebGPUConfiguration.newInstance(initialValues);
  onTestFinished(() => {
    configuration.finalize();
    configuration.delete();
  });
  return configuration;
}

async function createTimedScene(context, options = {}) {
  const scene = await createScene({
    ...options,
    configuration: createConfiguration(),
  });
  if (!scene) {
    context.skip('No WebGPU device is available.');
  }
  if (!scene.timer.isSupported()) {
    context.skip('The WebGPU adapter lacks timestamp-query.');
  }
  return scene;
}

// Renders until the timer delivers a frame that satisfies the predicate. Each
// render waits for the GPU to finish the previous one or for that delivery.
async function renderUntilDelivered(
  { renderWindow, view, timer },
  predicate = () => true
) {
  let delivered = null;
  const delivery = new Promise((resolve) => {
    const subscription = timer.onFrameTimes((frameTimes) => {
      if (predicate(frameTimes)) {
        subscription.unsubscribe();
        delivered = frameTimes;
        resolve();
      }
    });
  });
  while (!delivered) {
    renderWindow.render();
    await Promise.race([delivery, view.getDevice().onSubmittedWorkDone()]);
  }
  return delivered;
}

function recordDeliveries(timer) {
  const deliveries = [];
  timer.onFrameTimes((frameTimes) => deliveries.push(frameTimes));
  return deliveries;
}

// Runs the renders inside a validation error scope and expects no error.
async function renderChecked({ view }, render) {
  const device = view.getDevice().getHandle();
  device.pushErrorScope('validation');
  render();
  expect(await device.popErrorScope()).toBeNull();
}

function expectValidFrameTimes(frameTimes) {
  expect(frameTimes.passes.length).toBeGreaterThan(0);
  frameTimes.passes.forEach(({ label, ms }) => {
    expect(typeof label).toBe('string');
    expect(label.length).toBeGreaterThan(0);
    expect(Number.isFinite(ms)).toBe(true);
    expect(ms).toBeGreaterThanOrEqual(0);
  });
  const sum = frameTimes.passes.reduce((total, { ms }) => total + ms, 0);
  expect(frameTimes.totalMs).toBeCloseTo(sum, 9);
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'delivers per pass GPU times for rendered frames in frame order',
  async (context) => {
    const scene = await createTimedScene(context);
    const { timer } = scene;
    expect(timer.getEnabled()).toBe(false);
    timer.setEnabled(true);
    const deliveries = recordDeliveries(timer);

    const first = await renderUntilDelivered(scene);
    const second = await renderUntilDelivered(
      scene,
      ({ frameId }) => frameId > first.frameId
    );

    expectValidFrameTimes(first);
    expectValidFrameTimes(second);
    expect(first.passes[0].label).toBe('OpaquePass');
    expect(second.frameId).toBeLessThanOrEqual(timer.getFrameId());
    expect(timer.getLatestFrameTimes().frameId).toBeGreaterThanOrEqual(
      second.frameId
    );
    const ids = deliveries.map(({ frameId }) => frameId);
    ids.slice(1).forEach((id, i) => expect(id).toBeGreaterThan(ids[i]));
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'reports each pass of a frame with opaque and translucent actors',
  async (context) => {
    const scene = await createTimedScene(context, { translucent: true });
    scene.timer.setEnabled(true);

    const frameTimes = await renderUntilDelivered(scene);

    expectValidFrameTimes(frameTimes);
    expect(frameTimes.passes.length).toBeGreaterThan(1);
    const labels = frameTimes.passes.map(({ label }) => label);
    expect(labels).toContain('OpaquePass');
    expect(labels).toContain('translucentRender');
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'delivers nothing for frames rendered while disabled',
  async (context) => {
    const scene = await createTimedScene(context);
    const { renderWindow, view, timer } = scene;
    const deliveries = recordDeliveries(timer);

    for (let i = 0; i < 5; i++) {
      renderWindow.render();
    }
    await view.getDevice().onSubmittedWorkDone();
    const lastDisabledFrame = timer.getFrameId();
    expect(lastDisabledFrame).toBeGreaterThanOrEqual(5);
    expect(timer.getLatestFrameTimes()).toBe(null);

    timer.setEnabled(true);
    await renderUntilDelivered(scene);

    expect(deliveries.length).toBeGreaterThan(0);
    deliveries.forEach(({ frameId }) =>
      expect(frameId).toBeGreaterThan(lastDisabledFrame)
    );
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'can be enabled, disabled with frames in flight, and enabled again',
  async (context) => {
    const scene = await createTimedScene(context);
    const { renderWindow, view, timer } = scene;
    const deliveries = recordDeliveries(timer);

    timer.setEnabled(true);
    await renderUntilDelivered(scene);

    renderWindow.render();
    const lastEnabledFrame = timer.getFrameId();
    timer.setEnabled(false);
    for (let i = 0; i < 3; i++) {
      renderWindow.render();
    }
    await view.getDevice().onSubmittedWorkDone();
    const lastDisabledFrame = timer.getFrameId();

    timer.setEnabled(true);
    const resumed = await renderUntilDelivered(scene);

    expectValidFrameTimes(resumed);
    expect(resumed.frameId).toBeGreaterThan(lastDisabledFrame);
    const inFlightOrDisabled = deliveries.filter(
      ({ frameId }) =>
        frameId >= lastEnabledFrame && frameId <= lastDisabledFrame
    );
    expect(inFlightOrDisabled).toEqual([]);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'counts frames it cannot time instead of waiting for the GPU',
  async (context) => {
    const scene = await createTimedScene(context);
    const { renderWindow, timer } = scene;
    timer.setEnabled(true);

    const firstFrame = timer.getFrameId() + 1;
    const frameCount = 50;
    await renderChecked(scene, () => {
      for (let i = 0; i < frameCount; i++) {
        renderWindow.render();
      }
    });
    expect(timer.getFrameId()).toBe(firstFrame + frameCount - 1);
    const dropped = timer.getDroppedFrameCount();
    expect(dropped).toBeGreaterThan(0);
    expect(dropped).toBeLessThan(frameCount);

    const next = await renderUntilDelivered(
      scene,
      ({ frameId }) => frameId >= firstFrame + frameCount
    );
    expectValidFrameTimes(next);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'grows for frames with many passes and counts the frames that growing loses',
  async (context) => {
    const scene = await createTimedScene(context);
    const { renderWindow, timer } = scene;
    timer.setEnabled(true);

    // Without a pause between them, no render below can have its times
    // read back before the next one begins.
    await renderChecked(scene, () => {
      renderWindow.render();
      renderWindow.render();
      for (let i = 0; i < 19; i++) {
        renderWindow.addRenderer(vtkRenderer.newInstance());
      }
      // The first frame with twenty renderers has too many passes, and the
      // next one replaces the buffers the first two still wait on.
      renderWindow.render();
      renderWindow.render();
    });
    expect(timer.getDroppedFrameCount()).toBe(3);

    const grown = await renderUntilDelivered(scene);
    expectValidFrameTimes(grown);
    expect(grown.passes.length).toBeGreaterThanOrEqual(20);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'reports a device without timestamp-query as unsupported',
  async (context) => {
    const scene = await createScene({
      configuration: createConfiguration({ optionalFeatures: [] }),
    });
    if (!scene) {
      context.skip('No WebGPU device is available.');
    }
    const { renderWindow, view, timer } = scene;
    expect(timer.isSupported()).toBe(false);

    expect(timer.setEnabled(true)).toBe(true);
    await renderChecked(scene, () => {
      for (let i = 0; i < 5; i++) {
        renderWindow.render();
      }
    });
    await view.getDevice().onSubmittedWorkDone();

    expect(timer.getFrameId()).toBeGreaterThanOrEqual(5);
    expect(timer.getDroppedFrameCount()).toBe(0);
    expect(timer.getLatestFrameTimes()).toBe(null);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'counts dropped frames and times the next device',
  async (ctx) => {
    const fixture = await createTimedScene(ctx);
    const {
      renderWindow: renderTarget,
      view: gpuView,
      timer: frameTimer,
    } = fixture;
    const deliveries = recordDeliveries(frameTimer);
    const firstFrame = frameTimer.getFrameId() + 1;
    frameTimer.setEnabled(true);
    await renderUntilDelivered(fixture);

    renderTarget.render();
    renderTarget.render();
    const lastFrame = frameTimer.getFrameId();
    const previousDevice = gpuView.getDevice();
    expect((await replaceDevice(fixture)).reason).toBe('destroyed');
    expect(gpuView.getDevice()).not.toBe(previousDevice);

    // Each submitted frame must be delivered or counted as dropped.
    const completedFrames = deliveries.filter(
      ({ frameId }) => frameId <= lastFrame
    );
    expect(completedFrames.length + frameTimer.getDroppedFrameCount()).toBe(
      lastFrame - firstFrame + 1
    );
    expect(frameTimer.getDroppedFrameCount()).toBeGreaterThan(0);

    expect(frameTimer.isSupported()).toBe(true);
    const gpuDevice = gpuView.getDevice().getHandle();
    gpuDevice.pushErrorScope('validation');
    const nextFrame = await renderUntilDelivered(fixture);
    expect(await gpuDevice.popErrorScope()).toBeNull();
    expectValidFrameTimes(nextFrame);
    expect(nextFrame.frameId).toBeGreaterThan(lastFrame);
    expect(deliveries.filter(({ frameId }) => frameId <= lastFrame)).toEqual(
      completedFrames
    );
  }
);
