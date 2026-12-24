import { expect, it, onTestFinished, vi } from 'vitest';
import { setLoggerFunction } from 'vtk.js/Sources/macros';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkConeSource from 'vtk.js/Sources/Filters/Sources/ConeSource';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderTimerLog from 'vtk.js/Sources/Rendering/Core/RenderTimerLog';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkSphereSource from 'vtk.js/Sources/Filters/Sources/SphereSource';
import vtkWebGPUConfiguration from 'vtk.js/Sources/Rendering/WebGPU/Configuration';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';

const RENDER_EVENT = 'vtkRenderWindow::Render';

function addActor(gc, renderer, source, opacity = 1) {
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(source.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setOpacity(opacity);
  renderer.addActor(actor);
}

function addCone(gc, renderer) {
  addActor(
    gc,
    renderer,
    gc.registerResource(vtkConeSource.newInstance({ resolution: 60 }))
  );
}

function addTranslucentSphere(gc, renderer) {
  addActor(
    gc,
    renderer,
    gc.registerResource(
      vtkSphereSource.newInstance({ radius: 0.35, center: [0.3, 0.3, 0] })
    ),
    0.5
  );
}

// Skips the test when the browser offers no WebGPU device.
async function createConfiguration(context, optionalFeatures) {
  const configuration = vtkWebGPUConfiguration.newInstance(
    optionalFeatures && { optionalFeatures }
  );
  onTestFinished(() => {
    configuration.finalize();
    configuration.delete();
  });
  if (!(await configuration.initialize())) {
    context.skip('No WebGPU device is available.');
  }
  return configuration;
}

async function createScene(
  context,
  { sharedConfiguration, optionalFeatures, rendererCount = 1 } = {}
) {
  const configuration =
    sharedConfiguration ??
    (await createConfiguration(context, optionalFeatures));
  const gc = testUtils.createGarbageCollector();
  onTestFinished(() => gc.releaseResources());
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderers = Array.from({ length: rendererCount }, (_, i) => {
    const renderer = gc.registerResource(vtkRenderer.newInstance());
    renderer.setViewport(i / rendererCount, 0, (i + 1) / rendererCount, 1);
    renderWindow.addRenderer(renderer);
    addCone(gc, renderer);
    renderer.resetCamera();
    return renderer;
  });

  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setWebGPUConfiguration(configuration);
  view.setContainer(testUtils.createRenderContainer(gc));
  renderWindow.addView(view);
  view.setSize(200, 200);

  const initialized = new Promise((resolve) => {
    const subscription = view.onInitialized(() => {
      subscription.unsubscribe();
      resolve();
    });
  });
  view.initialize();
  await initialized;
  return {
    configuration,
    gc,
    renderWindow,
    renderers,
    view,
    timer: view.getRenderTimer(),
  };
}

async function createTimedScene(context, options) {
  const scene = await createScene(context, options);
  if (!scene.timer.isSupported()) {
    context.skip('The WebGPU adapter lacks timestamp-query.');
  }
  scene.timer.setLoggingEnabled(true);
  return scene;
}

// Renders inside a validation error scope and expects no error.
async function renderChecked({ renderWindow, view }) {
  const device = view.getDevice().getHandle();
  device.pushErrorScope('validation');
  renderWindow.render();
  expect(await device.popErrorScope()).toBeNull();
}

// Each wait lets the GPU finish the submitted work and the readback settle.
async function popWhenReady({ view, timer }) {
  while (!timer.frameReady()) {
    await view.getDevice().onSubmittedWorkDone();
  }
  return timer.popFirstReadyFrame();
}

// The names of nested events: a string, or { name: children }.
function getNames(events) {
  return events.map(({ name, events: children }) =>
    children.length ? { [name]: getNames(children) } : name
  );
}

function pickCenter({ renderers, view }) {
  return view.getSelector().selectAsync(renderers[0], 100, 100, 100, 100);
}

// Gives the view one top level render pass, whose traverse() calls draw() with
// a function that runs the default pass.
function wrapForwardPass(view, draw) {
  const [forwardPass] = view.getRenderPasses();
  view.setRenderPasses([
    {
      traverse: (...args) => draw(() => forwardPass.traverse(...args)),
      releaseGraphicsResources: forwardPass.releaseGraphicsResources,
    },
  ]);
}

function captureWarnings() {
  const warnings = [];
  const originalWarn = console.warn;
  setLoggerFunction('warn', (message) => warnings.push(message));
  onTestFinished(() => setLoggerFunction('warn', originalWarn));
  return warnings;
}

// The GPU objects of render timer logs on a device that are not destroyed.
function trackTimerObjects(deviceHandle) {
  const objects = new Set();
  ['createBuffer', 'createQuerySet'].forEach((method) => {
    const create = deviceHandle[method].bind(deviceHandle);
    deviceHandle[method] = (descriptor) => {
      const object = create(descriptor);
      if (descriptor.label?.startsWith('renderTimerLog')) {
        const destroy = object.destroy.bind(object);
        object.destroy = () => {
          objects.delete(object);
          destroy();
        };
        objects.add(object);
      }
      return object;
    };
  });
  return objects;
}

function expectWithin(event, parent) {
  expect(event.startTime).toBeGreaterThanOrEqual(parent.startTime);
  expect(event.endTime).toBeLessThanOrEqual(parent.endTime);
}

function expectRenderFrame(frame) {
  expect(frame.events.map(({ name }) => name)).toEqual([RENDER_EVENT]);
  const [render] = frame.events;
  expect(render.events.length).toBeGreaterThan(0);
  render.events.forEach((pass) => {
    expect(pass.name.length).toBeGreaterThan(0);
    expect(pass.events).toEqual([]);
    expect(
      vtkRenderTimerLog.getElapsedTimeMilliseconds(pass)
    ).toBeGreaterThanOrEqual(0);
    expectWithin(pass, render);
  });
  return render.events.map(({ name }) => name);
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'times the render passes of a frame inside the render event',
  async (context) => {
    const scene = await createTimedScene(context);
    addTranslucentSphere(scene.gc, scene.renderers[0]);

    await renderChecked(scene);
    const passes = expectRenderFrame(await popWhenReady(scene));

    expect(passes).toEqual(
      expect.arrayContaining([
        'OpaquePass',
        'translucentRender',
        'translucentFinal',
        'forwardPassBlit',
      ])
    );
    expect(scene.timer.frameReady()).toBe(false);
    expect(scene.timer.popFirstReadyFrame()).toEqual({ events: [] });
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'gives ready frames in render order',
  async (context) => {
    const scene = await createTimedScene(context);
    scene.renderWindow.render();
    addTranslucentSphere(scene.gc, scene.renderers[0]);
    scene.renderWindow.render();

    const first = expectRenderFrame(await popWhenReady(scene));
    const second = expectRenderFrame(await popWhenReady(scene));

    expect(first).not.toContain('translucentRender');
    expect(second).toContain('translucentRender');
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'drops the oldest frames past the frame limit',
  async (context) => {
    const scene = await createTimedScene(context);
    scene.timer.setFrameLimit(1);
    scene.renderWindow.render();
    addTranslucentSphere(scene.gc, scene.renderers[0]);
    scene.renderWindow.render();

    expect(expectRenderFrame(await popWhenReady(scene))).toContain(
      'translucentRender'
    );
    await scene.view.getDevice().onSubmittedWorkDone();
    expect(scene.timer.frameReady()).toBe(false);

    // A ready frame goes before a pending one.
    scene.renderWindow.render();
    while (!scene.timer.frameReady()) {
      await scene.view.getDevice().onSubmittedWorkDone();
    }
    scene.renderers[0].removeActor(scene.renderers[0].getActors()[1]);
    scene.renderWindow.render();
    expect(expectRenderFrame(await popWhenReady(scene))).not.toContain(
      'translucentRender'
    );
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'adds nothing to a frame while logging is disabled',
  async (context) => {
    const scene = await createTimedScene(context);
    const timerObjects = trackTimerObjects(scene.view.getDevice().getHandle());
    const beginRenderPass = vi.spyOn(
      GPUCommandEncoder.prototype,
      'beginRenderPass'
    );
    onTestFinished(() => beginRenderPass.mockRestore());
    scene.timer.setLoggingEnabled(false);
    await renderChecked(scene);
    await scene.view.getDevice().onSubmittedWorkDone();

    expect(timerObjects.size).toBe(0);
    expect(beginRenderPass).toHaveBeenCalled();
    beginRenderPass.mock.calls.forEach(([descriptor]) => {
      expect(descriptor.timestampWrites).toBeUndefined();
    });
    scene.timer.setLoggingEnabled(true);
    expect(scene.timer.frameReady()).toBe(false);
    expect(scene.timer.popFirstReadyFrame()).toEqual({ events: [] });
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'times every pass of the first frame of many renderers',
  async (context) => {
    const scene = await createTimedScene(context, { rendererCount: 17 });

    await renderChecked(scene);
    // Each renderer begins at least two render passes.
    const passes = expectRenderFrame(await popWhenReady(scene));
    expect(passes.length).toBeGreaterThanOrEqual(34);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'nests render passes in the open events',
  async (context) => {
    const scene = await createTimedScene(context);
    const { timer, view } = scene;
    const warnings = captureWarnings();
    wrapForwardPass(view, (render) => {
      const outer = timer.startScopedEvent('Outer');
      timer.markStartEvent('Empty');
      timer.markEndEvent();
      timer.markStartEvent('Inner');
      render();
      timer.markEndEvent();
      outer.stop();
      outer.stop();
    });

    await renderChecked(scene);
    const { events } = await popWhenReady(scene);

    expect(getNames(events)).toEqual([
      {
        [RENDER_EVENT]: [
          { Outer: [{ Inner: ['OpaquePass', 'forwardPassBlit'] }] },
        ],
      },
    ]);
    const inner = events[0].events[0].events[0];
    inner.events.forEach((pass) => expectWithin(pass, inner));
    expectWithin(inner, events[0]);
    expect(warnings).toEqual([]);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'keeps the frame of a render apart from an event that is open around it',
  async (context) => {
    const scene = await createTimedScene(context);
    const warnings = captureWarnings();

    scene.timer.setFrameLimit(1);
    scene.timer.markStartEvent('Interaction');
    scene.renderWindow.render();
    scene.timer.markEndEvent();
    // A frame without passes takes no place in the log.
    scene.timer.markStartEvent('Empty');
    scene.timer.markEndEvent();
    scene.timer.markFrame();

    expectRenderFrame(await popWhenReady(scene));
    expect(warnings).toEqual([
      expect.stringContaining("'Interaction' was never ended"),
      'No open events to end.',
    ]);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'times a pick only inside an event and never in the frame of a render',
  async (context) => {
    const scene = await createTimedScene(context);
    const { renderWindow, timer } = scene;
    const device = scene.view.getDevice().getHandle();
    timer.setFrameLimit(1);

    device.pushErrorScope('validation');
    renderWindow.render();
    expect(await pickCenter(scene)).toHaveLength(1);
    expect(await pickCenter(scene)).toHaveLength(1);
    timer.markFrame();
    expectRenderFrame(await popWhenReady(scene));

    await pickCenter(scene);
    renderWindow.render();
    expectRenderFrame(await popWhenReady(scene));
    expect(timer.frameReady()).toBe(false);

    timer.setFrameLimit(2);
    // The times of the first pick arrive before the second pick begins.
    timer.markStartEvent('Picks');
    await pickCenter(scene);
    const selection = pickCenter(scene);
    timer.markEndEvent();
    renderWindow.render();
    expect(getNames((await popWhenReady(scene)).events)).toEqual([
      { Picks: ['HardwareSelectionPass', 'HardwareSelectionPass'] },
    ]);
    expectRenderFrame(await popWhenReady(scene));
    await selection;
    expect(await device.popErrorScope()).toBeNull();
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'gives no frame for a render that throws and a right one for the next',
  async (context) => {
    const scene = await createTimedScene(context);
    const { renderWindow, timer, view } = scene;
    let failing = false;
    wrapForwardPass(view, (render) => {
      render();
      if (failing) {
        throw new Error('The render failed.');
      }
    });
    renderWindow.render();
    const previous = await popWhenReady(scene);

    failing = true;
    expect(() => renderWindow.render()).toThrow('The render failed.');
    expect(() => renderWindow.render()).toThrow('The render failed.');
    await pickCenter(scene);
    timer.markFrame();
    failing = false;
    await renderChecked(scene);

    const next = await popWhenReady(scene);
    expect(expectRenderFrame(next)).toEqual(['OpaquePass', 'forwardPassBlit']);
    expect(next.events[0].startTime).toBeGreaterThanOrEqual(
      previous.events[0].endTime
    );
    expect(timer.frameReady()).toBe(false);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'times the submitted passes of several top level render passes',
  async (context) => {
    const scene = await createTimedScene(context);
    const { renderWindow, view } = scene;
    renderWindow.render();
    const previous = await popWhenReady(scene);

    const [first] = view.getRenderPasses();
    const second = vtkWebGPUForwardPass.newInstance();
    view.setRenderPasses([first, second]);
    await renderChecked(scene);
    const next = await popWhenReady(scene);
    expectRenderFrame(next);
    expect(next.events[0].startTime).toBeGreaterThanOrEqual(
      previous.events[0].endTime
    );

    // The first pass submits its own commands.
    view.setRenderPasses([
      {
        traverse: (...args) => {
          first.traverse(...args);
          view.getDevice().submitCommandEncoder(view.getCommandEncoder());
        },
        releaseGraphicsResources: first.releaseGraphicsResources,
      },
      second,
    ]);
    await renderChecked(scene);
    expect(expectRenderFrame(await popWhenReady(scene))).toEqual([
      'OpaquePass',
      'forwardPassBlit',
      'OpaquePass',
      'forwardPassBlit',
    ]);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'keeps the frames of views that share a device apart',
  async (context) => {
    const opaque = await createTimedScene(context);
    const translucent = await createTimedScene(context, {
      sharedConfiguration: opaque.configuration,
    });
    addTranslucentSphere(translucent.gc, translucent.renderers[0]);
    expect(opaque.view.getDevice() === translucent.view.getDevice()).toBe(true);

    opaque.renderWindow.render();
    translucent.renderWindow.render();
    opaque.renderWindow.render();
    const frames = [
      await popWhenReady(opaque),
      await popWhenReady(opaque),
      await popWhenReady(translucent),
    ].map(expectRenderFrame);
    expect(
      frames.map((passes) => passes.includes('translucentRender'))
    ).toEqual([false, false, true]);

    // Releasing one view leaves the frames of the other alone.
    opaque.renderWindow.render();
    translucent.renderWindow.render();
    translucent.view.releaseGraphicsResources();
    expect(translucent.timer.isSupported()).toBe(false);
    expectRenderFrame(await popWhenReady(opaque));
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'leaves nothing behind when a view is deleted with frames in flight',
  async (context) => {
    const { renderWindow, timer, view } = await createTimedScene(context);
    const device = view.getDevice();
    const timerObjects = trackTimerObjects(device.getHandle());
    const rejections = [];
    const onRejection = ({ reason }) => rejections.push(reason);
    window.addEventListener('unhandledrejection', onRejection);
    onTestFinished(() =>
      window.removeEventListener('unhandledrejection', onRejection)
    );

    // Deletes the view after the first readback is mapped and before the timer
    // reads it, as another promise that settles at the same time can do.
    const { mapAsync } = GPUBuffer.prototype;
    const mapping = vi.spyOn(GPUBuffer.prototype, 'mapAsync');
    onTestFinished(() => mapping.mockRestore());
    const deleted = new Promise((resolve) => {
      mapping.mockImplementationOnce(async function mapThenDelete(...args) {
        await mapAsync.apply(this, args);
        renderWindow.removeView(view);
        view.delete();
        resolve();
      });
    });
    renderWindow.render();
    renderWindow.render();
    expect(timerObjects.size).toBeGreaterThan(0);

    await deleted;
    await device.onSubmittedWorkDone();
    await new Promise((resolve) => setTimeout(resolve));
    expect(rejections).toEqual([]);
    expect(timerObjects.size).toBe(0);
    expect(timer.isDeleted()).toBe(true);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'keeps timing frames after its graphics resources are released',
  async (context) => {
    const scene = await createTimedScene(context);
    scene.renderWindow.render();
    scene.timer.releaseGraphicsResources();

    await renderChecked(scene);
    expectRenderFrame(await popWhenReady(scene));
    expect(scene.timer.frameReady()).toBe(false);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'is not supported on a device without timestamp-query',
  async (context) => {
    const defaults = vtkWebGPUConfiguration.newInstance();
    const optionalFeatures = defaults
      .getOptionalFeatures()
      .filter((feature) => feature !== 'timestamp-query');
    defaults.delete();
    const scene = await createScene(context, { optionalFeatures });
    scene.timer.setLoggingEnabled(true);

    expect(scene.timer.isSupported()).toBe(false);
    await renderChecked(scene);
    await scene.view.getDevice().onSubmittedWorkDone();
    expect(scene.timer.frameReady()).toBe(false);
  }
);
