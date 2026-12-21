import { expect, it, onTestFinished } from 'vitest';
import macro from 'vtk.js/Sources/macros';
import { allowLogs } from 'vtk.js/Sources/Testing/logging';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkSphereSource from 'vtk.js/Sources/Filters/Sources/SphereSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPointGaussianMapper from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper';
import vtkPointSpriteMapper from 'vtk.js/Sources/Rendering/Core/PointSpriteMapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkTexture from 'vtk.js/Sources/Rendering/Core/Texture';
import vtkWebGPUConfiguration from 'vtk.js/Sources/Rendering/WebGPU/Configuration';

const SIZE = 64;

function texturedPlane(gc, renderer, offset) {
  const image = gc.registerResource(vtkImageData.newInstance());
  image.setDimensions(4, 4, 1);
  const texels = new Uint8Array(4 * 4 * 4);
  for (let i = 0; i < 16; i++) {
    texels.set([(i * 60) % 256, 255 - i * 15, (i % 3) * 120, 255], i * 4);
  }
  image
    .getPointData()
    .setScalars(
      vtkDataArray.newInstance({ numberOfComponents: 4, values: texels })
    );
  const texture = gc.registerResource(
    vtkTexture.newInstance({ interpolate: false })
  );
  texture.setInputData(image);
  const source = gc.registerResource(
    vtkPlaneSource.newInstance({
      origin: [offset, -1.8, 0.5],
      point1: [offset + 1.6, -1.8, 0.5],
      point2: [offset, -0.2, 0.5],
    })
  );
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(source.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  actor.addTexture(texture);
  actor.setVisibility(false);
  renderer.addActor(actor);
  return actor;
}

function points(gc, renderer, Mapper, options, y) {
  const polyData = gc.registerResource(vtkPolyData.newInstance());
  polyData
    .getPoints()
    .setData(Float32Array.of(-1.2, y, 0.5, 0, y, 0.5, 1.2, y, 0.5), 3);
  polyData.getPointData().setScalars(
    vtkDataArray.newInstance({
      numberOfComponents: 3,
      values: Uint8Array.of(255, 60, 60, 60, 255, 60, 60, 60, 255),
    })
  );
  const mapper = gc.registerResource(Mapper.newInstance(options));
  mapper.setInputData(polyData);
  mapper.setColorModeToDirectScalars();
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  renderer.addActor(actor);
  return { actor, mapper };
}

// Each object starts in a state whose pipelines the view compiled, and
// change() brings in a pipeline variant the view never used.
const objects = {
  'a textured polydata mesh': (gc, renderer) => {
    const actor = texturedPlane(gc, renderer, -0.8);
    return { actor, change: () => actor.setVisibility(true) };
  },
  'a point Gaussian in its power opacity variant': (gc, renderer) => {
    const { actor, mapper } = points(
      gc,
      renderer,
      vtkPointGaussianMapper,
      { emissive: false, scaleFactor: 0.4 },
      1
    );
    return { actor, change: () => mapper.setUsePowerOpacity(true) };
  },
  'point sprites in their circle variant': (gc, renderer) => {
    const { actor, mapper } = points(gc, renderer, vtkPointSpriteMapper, {}, 1);
    actor.getProperty().setPointSize(9);
    return { actor, change: () => mapper.setCircle(true) };
  },
};

// A view with a lit sphere that is always drawn, on its own device unless a
// configuration is given, so that no pipeline is cached when the test begins.
async function createScene(gc, mode, configuration) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(
    vtkRenderer.newInstance({ background: [0, 0, 0] })
  );
  renderWindow.addRenderer(renderer);
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);
  expect(view.getPipelineCompileMode()).toBe('sync');
  view.setPipelineCompileMode(mode);
  if (configuration) {
    view.setWebGPUConfiguration(configuration);
  }
  await new Promise((resolve) => {
    const ready = view.onInitialized(() => {
      ready.unsubscribe();
      resolve();
    });
    view.initialize();
  });

  const sphere = gc.registerResource(
    vtkSphereSource.newInstance({ center: [0, 0, -1], radius: 1.2 })
  );
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(sphere.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  renderer.addActor(actor);

  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(2);
  camera.setFocalPoint(0, 0, 0);
  camera.setPosition(0, 0, 5);
  return { renderWindow, renderer, view };
}

function nextPipelinesReady(view) {
  return new Promise((resolve) => {
    const subscription = view.onPipelinesReady(() => {
      subscription.unsubscribe();
      resolve();
    });
  });
}

// Renders once inside a validation error scope and resolves to the picture.
async function capture({ renderWindow, view }) {
  const device = view.getDevice().getHandle();
  device.pushErrorScope('validation');
  const image = view.captureNextImage();
  renderWindow.render();
  expect(await device.popErrorScope()).toBeNull();
  return image;
}

// Renders until every pipeline of the current state is compiled.
async function settle(scene) {
  const ready = nextPipelinesReady(scene.view);
  scene.renderWindow.render();
  await ready;
}

function recordErrors() {
  const errors = [];
  macro.setLoggerFunction('error', (...args) => errors.push(args.join(' ')));
  onTestFinished(() => macro.setLoggerFunction('error', console.error));
  return errors;
}

// Records each background compilation the native device is asked for.
function recordAsyncCompilations(view, alter = (descriptor) => descriptor) {
  const device = view.getDevice().getHandle();
  const compilations = [];
  const createRenderPipelineAsync =
    device.createRenderPipelineAsync.bind(device);
  device.createRenderPipelineAsync = (descriptor) => {
    const promise = createRenderPipelineAsync(alter(descriptor));
    compilations.push({ label: descriptor.label, promise });
    return promise;
  };
  onTestFinished(() => {
    delete device.createRenderPipelineAsync;
  });
  return compilations;
}

async function syncPictures(gc, build, states) {
  const scene = await createScene(gc, 'sync');
  const object = build(gc, scene.renderer);
  const pictures = {};
  for (const [name, apply] of Object.entries(states)) {
    apply(object);
    // eslint-disable-next-line no-await-in-loop
    pictures[name] = await capture(scene);
  }
  return pictures;
}

it.skipIf(!__VTK_TEST_WEBGPU__).each(Object.keys(objects))(
  'leaves out %s until its pipeline is ready, then draws it as in sync mode',
  async (name) => {
    const gc = testUtils.createGarbageCollector();
    onTestFinished(() => gc.releaseResources());
    const build = objects[name];
    const reference = await syncPictures(gc, build, {
      without: ({ actor }) => actor.setVisibility(false),
      changed: ({ actor, change }) => {
        actor.setVisibility(true);
        change();
      },
    });

    const scene = await createScene(gc, 'async');
    const object = build(gc, scene.renderer);
    await settle(scene);
    const compilations = recordAsyncCompilations(scene.view);

    object.change();
    const ready = nextPipelinesReady(scene.view);
    const before = await capture(scene);
    await ready;
    const after = await capture(scene);

    expect(compilations.length).toBeGreaterThan(0);
    expect(reference.changed).not.toBe(reference.without);
    expect(before).toBe(reference.without);
    expect(after).toBe(reference.changed);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each(Object.keys(objects))(
  'draws %s in the first frame after a change to sync mode',
  async (name) => {
    const gc = testUtils.createGarbageCollector();
    onTestFinished(() => gc.releaseResources());
    const build = objects[name];
    const reference = await syncPictures(gc, build, {
      without: ({ actor }) => actor.setVisibility(false),
      changed: ({ actor, change }) => {
        actor.setVisibility(true);
        change();
      },
    });

    const scene = await createScene(gc, 'async');
    const object = build(gc, scene.renderer);
    await settle(scene);

    object.change();
    scene.renderWindow.render();
    expect(scene.view.getDevice().hasPendingPipelines()).toBe(true);
    scene.view.setPipelineCompileMode('sync');

    expect(reference.changed).not.toBe(reference.without);
    expect(await capture(scene)).toBe(reference.changed);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'compiles a pipeline once when a second object needs it while it compiles',
  async () => {
    const gc = testUtils.createGarbageCollector();
    onTestFinished(() => gc.releaseResources());
    const both = await (async () => {
      const scene = await createScene(gc, 'sync');
      texturedPlane(gc, scene.renderer, -1.8).setVisibility(true);
      texturedPlane(gc, scene.renderer, 0.2).setVisibility(true);
      return capture(scene);
    })();

    const scene = await createScene(gc, 'async');
    const first = texturedPlane(gc, scene.renderer, -1.8);
    const second = texturedPlane(gc, scene.renderer, 0.2);
    await settle(scene);
    const compilations = recordAsyncCompilations(scene.view);
    const device = scene.view.getDevice();

    first.setVisibility(true);
    scene.renderWindow.render();
    const forFirst = compilations.length;
    second.setVisibility(true);
    scene.renderWindow.render();
    await device.waitForPendingPipelines();
    expect(device.hasPendingPipelines()).toBe(false);

    expect(forFirst).toBeGreaterThan(0);
    expect(compilations.length).toBe(forFirst);
    expect(await capture(scene)).toBe(both);
    first.setVisibility(false);
    expect(await capture(scene)).not.toBe(both);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'draws the latest variant when the variant changes during a compilation',
  async () => {
    const gc = testUtils.createGarbageCollector();
    onTestFinished(() => gc.releaseResources());
    const build = objects['a point Gaussian in its power opacity variant'];
    const reference = await syncPictures(gc, build, {
      without: ({ actor }) => actor.setVisibility(false),
      latest: ({ actor, change }) => {
        actor.setVisibility(true);
        change();
        actor.getMapper().setEmissive(true);
      },
    });

    const scene = await createScene(gc, 'async');
    const object = build(gc, scene.renderer);
    await settle(scene);
    const compilations = recordAsyncCompilations(scene.view);
    const ready = nextPipelinesReady(scene.view);

    object.change();
    scene.renderWindow.render();
    const forFirstVariant = compilations.length;
    object.actor.getMapper().setEmissive(true);
    const before = await capture(scene);
    await ready;
    const after = await capture(scene);

    expect(forFirstVariant).toBeGreaterThan(0);
    expect(compilations.length).toBeGreaterThan(forFirstVariant);
    expect(reference.latest).not.toBe(reference.without);
    expect(before).toBe(reference.without);
    expect(after).toBe(reference.latest);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'reports a failed compilation once and does not retry it',
  async () => {
    const gc = testUtils.createGarbageCollector();
    onTestFinished(() => gc.releaseResources());
    const build = objects['point sprites in their circle variant'];
    const reference = await syncPictures(gc, build, {
      without: ({ actor }) => actor.setVisibility(false),
    });

    const scene = await createScene(gc, 'async');
    const object = build(gc, scene.renderer);
    await settle(scene);
    const errors = recordErrors();
    // A vertex entry point that the module lacks fails pipeline validation.
    const compilations = recordAsyncCompilations(scene.view, (descriptor) =>
      descriptor.label.includes('-circle')
        ? {
            ...descriptor,
            vertex: { ...descriptor.vertex, entryPoint: 'missing' },
          }
        : descriptor
    );
    const ready = nextPipelinesReady(scene.view);

    object.change();
    scene.renderWindow.render();
    await ready;
    const pictures = [];
    for (let i = 0; i < 3; i++) {
      // eslint-disable-next-line no-await-in-loop
      pictures.push(await capture(scene));
    }

    expect(compilations.length).toBeGreaterThan(0);
    expect(compilations.every(({ label }) => label.includes('-circle'))).toBe(
      true
    );
    expect(errors.length).toBe(compilations.length);
    errors.forEach((error) =>
      expect(error).toMatch(/Failed to create render pipeline/)
    );
    pictures.forEach((picture) => expect(picture).toBe(reference.without));
    expect(scene.view.getDevice().hasPendingPipelines()).toBe(false);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'drops compilations pending when the device is destroyed',
  async () => {
    const gc = testUtils.createGarbageCollector();
    onTestFinished(() => gc.releaseResources());
    const scene = await createScene(gc, 'async');
    const object = objects['a textured polydata mesh'](gc, scene.renderer);
    await settle(scene);
    const errors = recordErrors();
    const compilations = recordAsyncCompilations(scene.view);
    const device = scene.view.getDevice();
    const lost = new Promise((resolve) => {
      scene.view.onDeviceLost(resolve);
    });

    object.change();
    scene.renderWindow.render();
    expect(device.hasPendingPipelines()).toBe(true);
    const waited = device.waitForPendingPipelines();
    allowLogs('warn', /WebGPU device lost/);
    device.getHandle().destroy();
    expect((await lost).reason).toBe('destroyed');
    await waited;
    await Promise.allSettled(compilations.map(({ promise }) => promise));

    expect(compilations.length).toBeGreaterThan(0);
    expect(device.hasPendingPipelines()).toBe(false);
    expect(errors.filter((e) => /Failed to create/.test(e))).toEqual([]);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'calls nothing on a view deleted while its pipelines compile',
  async () => {
    const gc = testUtils.createGarbageCollector();
    onTestFinished(() => gc.releaseResources());
    // The device outlives the view, as for views sharing a configuration.
    const configuration = vtkWebGPUConfiguration.newInstance();
    onTestFinished(() => {
      configuration.finalize();
      configuration.delete();
    });
    const scene = await createScene(gc, 'async', configuration);
    const object = objects['a textured polydata mesh'](gc, scene.renderer);
    await settle(scene);
    const errors = recordErrors();
    const compilations = recordAsyncCompilations(scene.view);
    const device = scene.view.getDevice();
    const deviceReady = new Promise((resolve) => {
      const subscription = device.onPipelinesReady(() => {
        subscription.unsubscribe();
        resolve();
      });
    });
    let viewCalls = 0;
    scene.view.onPipelinesReady(() => {
      viewCalls += 1;
    });

    object.change();
    scene.renderWindow.render();
    scene.renderWindow.removeView(scene.view);
    scene.view.delete();
    await deviceReady;

    expect(compilations.length).toBeGreaterThan(0);
    expect(viewCalls).toBe(0);
    expect(errors).toEqual([]);
  }
);
