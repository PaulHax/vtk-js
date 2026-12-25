import { expect, it, vi } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPointGaussianMapper from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import {
  capture,
  countLitPixels,
  lookDownZ,
  replaceDevice,
  rgbaAt,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import vtkWebGPUGaussianPageStorage, {
  packGaussianTuples,
  TUPLE_BYTES,
} from 'vtk.js/Sources/Rendering/WebGPU/GaussianPageStorage';
import vtkWebGPUSourceOverTranslucentPass from 'vtk.js/Sources/Rendering/WebGPU/SourceOverTranslucentPass';
import { allowLogs } from 'vtk.js/Sources/Testing/logging';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 96;
const CENTER = SIZE / 2;
// A parallel scale of 2 shows 24 px per unit.
const PX = 24;
const PAGE_TUPLES = 4;
const RED = [1, 0, 0, 1];
const BLUE = [0, 0, 1, 1];
const GREEN = [0, 1, 0, 1];

// One isotropic splat per entry: page-local position, opacity and colour.
const splats = (entries) =>
  packGaussianTuples({
    count: entries.length,
    positions: entries.flatMap(([position]) => position),
    opacities: entries.map(([, opacity]) => opacity),
    scales: entries.flatMap(() => [0.12, 0.12, 0.12]),
    colors: entries.flatMap(([, , color]) => color),
  });

// Tile A sits left of the center and tile B right of it. Each has an opaque
// splat at its origin and a translucent one at (0, 0.75), where they overlap.
const TILE_A = splats([
  [[0, 0, 0], 1, RED],
  [[0.75, 0.75, 0], 0.6, RED],
]);
const TILE_B = splats([
  [[0, 0, 0], 1, BLUE],
  [[-0.75, 0.75, 0], 0.6, BLUE],
]);

const LEFT = [CENTER - 0.75 * PX, CENTER];
const RIGHT = [CENTER + 0.75 * PX, CENTER];
const OVERLAP = [CENTER, CENTER + 0.75 * PX];

// An initialized WebGPU view with its own configuration, so its own device,
// compositing translucency in submitted order.
async function createView(gc, renderWindow) {
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);
  expect(navigator.gpu, 'the WebGPU job must expose WebGPU').toBeDefined();
  await new Promise((resolve) => {
    const ready = view.onInitialized(() => {
      ready.unsubscribe();
      resolve();
    });
    view.initialize();
  });
  view.setRenderPasses([
    gc.registerResource(
      vtkWebGPUForwardPass.newInstance({
        translucentPass: gc.registerResource(
          vtkWebGPUSourceOverTranslucentPass.newInstance()
        ),
      })
    ),
  ]);
  return view;
}

// A black renderer in a new render window and view.
async function createRenderer(gc) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(
    vtkRenderer.newInstance({ background: [0, 0, 0] })
  );
  renderWindow.addRenderer(renderer);
  const view = await createView(gc, renderWindow);
  return { renderWindow, renderer, view };
}

// An unlit opaque green plane at z = -1 from x, y = -2 up to y = top.
function createGround(gc, top) {
  const plane = gc.registerResource(
    vtkPlaneSource.newInstance({
      origin: [-2, -2, -1],
      point1: [2, -2, -1],
      point2: [-2, top, -1],
    })
  );
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(plane.getOutputPort());
  const ground = gc.registerResource(vtkActor.newInstance());
  ground.setMapper(mapper);
  ground.getProperty().setColor(0, 1, 0);
  ground.getProperty().setLighting(false);
  return ground;
}

async function createScene(gc) {
  const { renderWindow, renderer, view } = await createRenderer(gc);

  const storage = gc.registerResource(
    vtkWebGPUGaussianPageStorage.newInstance({
      pageTupleCount: PAGE_TUPLES,
      pageCount: 4,
    })
  );
  storage.attachDevice(view.getDevice());
  const a = storage.allocatePage();
  const b = storage.allocatePage();
  storage.setPageOrigin(a, [-0.75, 0, 0]);
  storage.setPageOrigin(b, [0.75, 0, 0]);
  storage.writeTuples(a, 0, TILE_A);
  storage.writeTuples(b, 0, TILE_B);

  const mapper = gc.registerResource(
    vtkPointGaussianMapper.newInstance({ emissive: false, scaleFactor: 1 })
  );
  mapper.setPreparedPointPages({
    storage,
    ranges: Uint32Array.of(a, 0, 2, b, 0, 2),
  });
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  renderer.addActor(actor);

  const camera = lookDownZ(renderer, 2);
  return { renderWindow, renderer, view, storage, mapper, camera, a, b };
}

const bytesOf = (data, offset = 0, size = undefined) =>
  ArrayBuffer.isView(data)
    ? (size ?? data.length - offset) * data.BYTES_PER_ELEMENT
    : (size ?? data.byteLength - offset);

// Bytes written to and buffers created on the device while run() executes,
// keyed by buffer label.
async function recordUploads(view, run) {
  const device = view.getDevice().getHandle();
  const write = vi.spyOn(device.queue, 'writeBuffer');
  const create = vi.spyOn(device, 'createBuffer');
  try {
    const result = await run();
    const written = {};
    for (const [buffer, , data, offset, size] of write.mock.calls) {
      written[buffer.label] =
        (written[buffer.label] ?? 0) + bytesOf(data, offset, size);
    }
    const created = create.mock.calls.map(([descriptor]) => descriptor.label);
    return { result, written, created };
  } finally {
    write.mockRestore();
    create.mockRestore();
  }
}

const near = (a, b, tolerance = 2) =>
  a.every((value, i) => Math.abs(value - b[i]) <= tolerance);

// Pixels that differ by more than the tolerance in any channel.
function changedPixels(before, after, tolerance = 2) {
  const changed = [];
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (!near(rgbaAt(before, x, y), rgbaAt(after, x, y), tolerance)) {
        changed.push([x, y]);
      }
    }
  }
  return changed;
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU draws two tiles from shared pages and rewrites only a subrange',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      const before = await capture(scene);
      expect(rgbaAt(before, ...LEFT)[0]).toBeGreaterThan(200);
      expect(rgbaAt(before, ...RIGHT)[2]).toBeGreaterThan(200);
      expect(rgbaAt(before, CENTER, CENTER).slice(0, 3)).toEqual([0, 0, 0]);

      const { written: writeBytes } = await recordUploads(scene.view, () =>
        scene.storage.writeTuples(scene.b, 0, splats([[[0, 0, 0], 1, GREEN]]))
      );
      expect(writeBytes).toEqual({ gaussianPages: TUPLE_BYTES });

      const {
        result: after,
        written,
        created,
      } = await recordUploads(scene.view, () => capture(scene));
      expect(written.gaussianPages ?? 0).toBe(0);
      expect(created).not.toContain('gaussianPages');
      expect(rgbaAt(after, ...RIGHT)[1]).toBeGreaterThan(200);
      expect(rgbaAt(after, ...RIGHT)[2]).toBeLessThan(30);
      const changed = changedPixels(before, after);
      expect(changed.length).toBeGreaterThan(20);
      for (const [x, y] of changed) {
        expect(Math.hypot(x - RIGHT[0], y - RIGHT[1])).toBeLessThan(12);
      }

      // Ranges choose what is drawn without touching the pages.
      scene.mapper.setPreparedPointPages({
        storage: scene.storage,
        ranges: Uint32Array.of(scene.a, 0, 1),
      });
      const leftOnly = await capture(scene);
      expect(rgbaAt(leftOnly, ...LEFT)[0]).toBeGreaterThan(200);
      expect(rgbaAt(leftOnly, ...RIGHT).slice(0, 3)).toEqual([0, 0, 0]);
      expect(rgbaAt(leftOnly, ...OVERLAP).slice(0, 3)).toEqual([0, 0, 0]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU page order changes the blend without rewriting tuples',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      const slot = (page, tuple) => page * PAGE_TUPLES + tuple;
      const order = gc.registerResource(
        vtkDataArray.newInstance({
          values: Uint32Array.of(slot(scene.a, 1), slot(scene.b, 1)),
        })
      );
      scene.mapper.setPreparedPointPages({ storage: scene.storage, order });
      const blueLast = rgbaAt(await capture(scene), ...OVERLAP);
      expect(blueLast[2]).toBeGreaterThan(blueLast[0] + 40);

      order.setData(Uint32Array.of(slot(scene.b, 1), slot(scene.a, 1)));
      const { result, written, created } = await recordUploads(scene.view, () =>
        capture(scene)
      );
      const redLast = rgbaAt(result, ...OVERLAP);
      expect(redLast[0]).toBeGreaterThan(redLast[2] + 40);
      expect(written.splatOrder).toBe(2 * Uint32Array.BYTES_PER_ELEMENT);
      expect(written.gaussianPages ?? 0).toBe(0);
      expect(created).not.toContain('gaussianPages');
      // Only the ordered subset is drawn.
      expect(rgbaAt(result, ...LEFT).slice(0, 3)).toEqual([0, 0, 0]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU page order draws only while all of its pages are allocated',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      const { storage, a, b } = scene;
      const order = gc.registerResource(
        vtkDataArray.newInstance({
          values: Uint32Array.of(a * PAGE_TUPLES, b * PAGE_TUPLES),
        })
      );
      scene.mapper.setPreparedPointPages({ storage, order });
      const drawn = await capture(scene);
      expect(rgbaAt(drawn, ...LEFT)[0]).toBeGreaterThan(200);
      expect(rgbaAt(drawn, ...RIGHT)[2]).toBeGreaterThan(200);

      // Pages that the order does not use come and go.
      const other = storage.allocatePage();
      expect((await capture(scene)).data).toEqual(drawn.data);
      storage.releasePage(other);
      expect((await capture(scene)).data).toEqual(drawn.data);

      // Without one of its pages, the order draws nothing of the other either.
      allowLogs('error', /must reference allocated pages/);
      storage.releasePage(b);
      expect(countLitPixels(await capture(scene))).toBe(0);

      expect(storage.allocatePage()).toBe(b);
      storage.setPageOrigin(b, [0.75, 0, 0]);
      expect((await capture(scene)).data).toEqual(drawn.data);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU camera moves and far origins never repack page tuples',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      const reference = await capture(scene);

      // A small pan moves the image only.
      scene.camera.setFocalPoint(0.25, 0, 0);
      scene.camera.setPosition(0.25, 0, 8);
      const pan = await recordUploads(scene.view, () => capture(scene));
      expect(pan.written.gaussianPages ?? 0).toBe(0);
      expect(pan.written.pageOffsets ?? 0).toBe(0);
      expect(rgbaAt(pan.result, LEFT[0] - 6, LEFT[1])[0]).toBeGreaterThan(200);

      // Far from the origin the stabilized center moves with the camera, and
      // only the page translations are uploaded. Float32 positions there
      // would be quantized to half a unit.
      const far = 5e6;
      scene.storage.setPageOrigin(scene.a, [far - 0.75, 0, 0]);
      scene.storage.setPageOrigin(scene.b, [far + 0.75, 0, 0]);
      scene.camera.setFocalPoint(far, 0, 0);
      scene.camera.setPosition(far, 0, 8);
      const moved = await recordUploads(scene.view, () => capture(scene));
      expect(moved.written.gaussianPages ?? 0).toBe(0);
      expect(moved.created).not.toContain('gaussianPages');
      expect(moved.written.pageOffsets).toBe(4 * 4 * 4);
      expect(changedPixels(reference, moved.result)).toEqual([]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU translucent page points blend over opaque geometry',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { renderWindow, renderer, view } = await createRenderer(gc);
      const storage = gc.registerResource(
        vtkWebGPUGaussianPageStorage.newInstance({ pageTupleCount: 1 })
      );
      storage.attachDevice(view.getDevice());
      const page = storage.allocatePage();
      storage.writeTuples(page, 0, splats([[[0, 0, 0], 0.5, RED]]));
      // Simple points: scale factor zero draws squares of the point size.
      const mapper = gc.registerResource(
        vtkPointGaussianMapper.newInstance({ emissive: false, scaleFactor: 0 })
      );
      mapper.setPreparedPointPages({
        storage,
        ranges: Uint32Array.of(page, 0, 1),
      });
      const points = gc.registerResource(vtkActor.newInstance());
      points.setMapper(mapper);
      points.getProperty().setPointSize(16);
      // The points come first, so only a translucent draw lets the ground
      // behind them show through.
      renderer.addActor(points);
      renderer.addActor(createGround(gc, 2));

      lookDownZ(renderer, 2);
      const image = await capture({ renderWindow, view });
      const rgb = rgbaAt(image, CENTER, CENTER).slice(0, 3);
      expect(near(rgb, [128, 128, 0], 4), `half red over green: ${rgb}`).toBe(
        true
      );
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU page storage starts a new generation and recovers after a rewrite',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      const reference = await capture(scene);
      const generation = scene.storage.getGeneration();

      scene.storage.releaseGraphicsResources();
      const lost = await capture(scene);
      expect(scene.storage.getGeneration()).toBe(generation + 1);
      expect(rgbaAt(lost, ...LEFT).slice(0, 3)).toEqual([0, 0, 0]);
      expect(rgbaAt(lost, ...RIGHT).slice(0, 3)).toEqual([0, 0, 0]);

      scene.storage.writeTuples(scene.a, 0, TILE_A);
      scene.storage.writeTuples(scene.b, 0, TILE_B);
      expect(changedPixels(reference, await capture(scene))).toEqual([]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU pages and meshes recover on a recreated view with a new device',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      // An opaque mesh along the bottom edge, rebuilt from its CPU data.
      scene.renderer.addActor(createGround(gc, -1.5));

      const reference = await capture(scene);
      expect(rgbaAt(reference, CENTER, 3).slice(0, 3)).toEqual([0, 255, 0]);
      const oldDevice = scene.view.getDevice();
      const generation = scene.storage.getGeneration();

      scene.renderWindow.removeView(scene.view);
      scene.view.releaseGraphicsResources();
      const view = await createView(gc, scene.renderWindow);
      const replaced = { renderWindow: scene.renderWindow, view };
      expect(view.getDevice()).not.toBe(oldDevice);

      // The mapper attaches the storage to the new device, which starts a
      // generation of zeroed pages until the caller rewrites them.
      const rebuilt = await capture(replaced);
      expect(scene.storage.getGeneration()).toBe(generation + 1);
      expect(scene.storage.getDevice()).toBe(view.getDevice());
      expect(rgbaAt(rebuilt, CENTER, 3).slice(0, 3)).toEqual([0, 255, 0]);
      expect(rgbaAt(rebuilt, ...LEFT).slice(0, 3)).toEqual([0, 0, 0]);

      scene.storage.writeTuples(scene.a, 0, TILE_A);
      scene.storage.writeTuples(scene.b, 0, TILE_B);
      expect(changedPixels(reference, await capture(replaced))).toEqual([]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'reproduces the Gaussian image after device replacement',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      const fixture = await createScene(resources);
      fixture.renderer.addActor(createGround(resources, -1.5));
      const original = await capture(fixture);
      const previousDevice = fixture.view.getDevice();
      const previousGeneration = fixture.storage.getGeneration();

      expect((await replaceDevice(fixture)).reason).toBe('destroyed');
      expect(fixture.view.getDevice()).not.toBe(previousDevice);

      // Only the ground should appear before the next upload.
      const emptyPages = await capture(fixture);
      expect(fixture.storage.getGeneration()).toBe(previousGeneration + 1);
      expect(fixture.storage.getDevice()).toBe(fixture.view.getDevice());
      expect(rgbaAt(emptyPages, CENTER, 3).slice(0, 3)).toEqual([0, 255, 0]);
      expect(rgbaAt(emptyPages, ...LEFT).slice(0, 3)).toEqual([0, 0, 0]);
      expect(rgbaAt(emptyPages, ...OVERLAP).slice(0, 3)).toEqual([0, 0, 0]);

      fixture.storage.writeTuples(fixture.a, 0, TILE_A);
      fixture.storage.writeTuples(fixture.b, 0, TILE_B);
      expect(changedPixels(original, await capture(fixture))).toEqual([]);
    } finally {
      resources.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each(['opacity array', 'direct color', 'page'])(
  'applies amplified finite-support opacity from %s',
  async (source) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createRenderer(gc);
      const { renderer, view } = scene;
      lookDownZ(renderer, 2);
      view.setMultiSample(1);

      const mapper = gc.registerResource(
        vtkPointGaussianMapper.newInstance({
          emissive: false,
          scaleFactor: 0.25,
          boundScale: 6,
        })
      );
      const actor = gc.registerResource(vtkActor.newInstance());
      actor.setMapper(mapper);
      actor.getProperty().setColor(1, 0, 0);
      renderer.addActor(actor);

      let setOpacity;
      if (source === 'page') {
        const storage = gc.registerResource(
          vtkWebGPUGaussianPageStorage.newInstance({
            pageTupleCount: 1,
            pageCount: 1,
          })
        );
        storage.attachDevice(view.getDevice());
        const page = storage.allocatePage();
        mapper.setPreparedPointPages({
          storage,
          ranges: Uint32Array.of(page, 0, 1),
        });
        setOpacity = (opacity, colorAlpha = 1) =>
          storage.writeTuples(
            page,
            0,
            packGaussianTuples({
              count: 1,
              positions: [0, 0, 0],
              scales: [1, 1, 1],
              colors: [1, 0, 0, colorAlpha],
              opacities: opacity === undefined ? undefined : [opacity],
            })
          );
      } else {
        const points = gc.registerResource(vtkPolyData.newInstance());
        points.getPoints().setData(Float32Array.of(0, 0, 0), 3);
        mapper.setInputData(points);
        const direct = source === 'direct color';
        const components = direct ? 4 : 1;
        const array = gc.registerResource(
          vtkDataArray.newInstance({
            name: 'splat',
            numberOfComponents: components,
            values: new Float32Array(components),
          })
        );
        points.getPointData().addArray(array);
        if (direct) mapper.setDirectColorArray('splat');
        else mapper.setOpacityArray('splat');
        setOpacity = (opacity) =>
          array.setData(
            direct
              ? Float32Array.of(1, 0, 0, opacity)
              : Float32Array.of(opacity)
          );
      }

      const sigmaPx = 0.25 * PX;
      const at = (image, dx) => rgbaAt(image, CENTER + dx, CENTER)[0];
      const gaussianAt = (dx) =>
        Math.exp((-0.5 * ((dx + 0.5) ** 2 + 0.5 ** 2)) / sigmaPx ** 2);
      const device = view.getDevice().getHandle();
      async function readImage() {
        device.pushErrorScope('validation');
        const image = await capture(scene);
        expect(await device.popErrorScope()).toBeNull();
        return image;
      }

      setOpacity(0.6);
      const normal = await readImage();
      mapper.setUsePowerOpacity(true);
      const finite = await readImage();
      expect(at(normal, 0)).toBeGreaterThan(140);
      for (const dx of [0, 6, 12]) {
        expect(Math.abs(at(finite, dx) - at(normal, dx))).toBeLessThanOrEqual(
          1
        );
      }
      expect(at(normal, 18)).toBeGreaterThan(0);
      expect(at(finite, 18)).toBe(0);

      mapper.setUsePowerOpacity(false);
      expect((await readImage()).data).toEqual(normal.data);
      mapper.setUsePowerOpacity(true);

      if (source === 'page') {
        setOpacity(1);
        const explicitOpacity = await readImage();
        setOpacity(undefined, 0.125);
        const colorOnly = await readImage();
        expect(at(colorOnly, 0)).toBeGreaterThan(245);
        expect(colorOnly.data).toEqual(explicitOpacity.data);
      }

      // Alpha two extends the support to about 3.49 standard deviations.
      setOpacity(2);
      const widerSupport = await readImage();
      expect(at(widerSupport, 20)).toBeGreaterThan(0);
      expect(at(widerSupport, 21)).toBe(0);

      setOpacity(1000);
      // The kernel extends beyond the ordinary three-sigma footprint.
      mapper.setBoundScale(3);
      const amplified = await readImage();
      actor.getProperty().setOpacity(0.4);
      const dimmed = await readImage();
      for (const dx of [0, 12, 24]) {
        const expected = 255 * (1 - (1 - gaussianAt(dx)) ** 1000);
        expect(Math.abs(at(amplified, dx) - expected)).toBeLessThanOrEqual(2);
        expect(Math.abs(at(dimmed, dx) - 0.4 * expected)).toBeLessThanOrEqual(
          2
        );
      }

      setOpacity(0.6);
      mapper.setScaleFactor(0);
      actor.getProperty().setOpacity(1);
      actor.getProperty().setPointSize(9);
      const sprite = await readImage();
      mapper.setUsePowerOpacity(false);
      const ordinarySprite = await readImage();
      expect(at(sprite, 0)).toBeGreaterThan(140);
      expect(sprite.data).toEqual(ordinarySprite.data);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'clips amplified opacity across both axes of a rotated Gaussian',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createRenderer(gc);
      const { renderer, view } = scene;
      lookDownZ(renderer, 2);
      view.setMultiSample(1);
      const storage = gc.registerResource(
        vtkWebGPUGaussianPageStorage.newInstance({
          pageTupleCount: 1,
          pageCount: 1,
        })
      );
      storage.attachDevice(view.getDevice());
      const page = storage.allocatePage();
      storage.writeTuples(
        page,
        0,
        packGaussianTuples({
          count: 1,
          positions: [0, 0, 0],
          scales: [0.2, 0.08, 0.1],
          rotations: [Math.cos(Math.PI / 8), 0, 0, Math.sin(Math.PI / 8)],
          colors: RED,
          opacities: [2],
        })
      );
      const mapper = gc.registerResource(
        vtkPointGaussianMapper.newInstance({
          emissive: false,
          usePowerOpacity: true,
        })
      );
      mapper.setPreparedPointPages({
        storage,
        ranges: Uint32Array.of(page, 0, 1),
      });
      const actor = gc.registerResource(vtkActor.newInstance());
      actor.setMapper(mapper);
      renderer.addActor(actor);

      const image = await capture(scene);
      const red = (x, y) => rgbaAt(image, CENTER + x, CENTER + y)[0];
      // The 45 degree rotation puts the longer axis along x=y. Probe either
      // side of the cutoff along both axes, using pixel-center coordinates.
      expect(red(11, 11)).toBeGreaterThan(0);
      expect(red(12, 12)).toBe(0);
      expect(red(4, -5)).toBeGreaterThan(0);
      expect(red(5, -6)).toBe(0);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU pages grow on the GPU, keeping slots, contents and generation',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await createScene(gc);
      const { storage, mapper, view, a, b } = scene;
      const before = await capture(scene);
      const generation = storage.getGeneration();

      const { result: grown, written } = await recordUploads(view, () =>
        storage.grow(6)
      );
      expect(grown).toBe(true);
      expect(written.gaussianPages ?? 0).toBe(0);
      expect(storage.getPageCount()).toBe(6);
      expect(storage.getGeneration()).toBe(generation);
      expect(storage.getPageOrigin(b)).toEqual([0.75, 0, 0]);
      expect((await capture(scene)).data).toEqual(before.data);

      // New pages are allocated after the existing ones and draw with them.
      storage.allocatePage();
      storage.allocatePage();
      const c = storage.allocatePage();
      expect(c).toBe(4);
      storage.setPageOrigin(c, [0, -0.75, 0]);
      storage.writeTuples(c, 0, splats([[[0, 0, 0], 1, GREEN]]));
      mapper.setPreparedPointPages({
        storage,
        ranges: Uint32Array.of(a, 0, 2, b, 0, 2, c, 0, 1),
      });
      const after = await capture(scene);
      expect(near(rgbaAt(after, ...LEFT), rgbaAt(before, ...LEFT))).toBe(true);
      const below = rgbaAt(after, CENTER, CENTER - 0.75 * PX);
      expect(below[1]).toBeGreaterThan(200);
      expect(() => storage.grow(5)).toThrow();
      expect(storage.grow(6)).toBe(false);
    } finally {
      gc.releaseResources();
    }
  }
);
