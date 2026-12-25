/* eslint-disable no-undef */

import { mat4, vec3 } from 'gl-matrix';
import { expect, it, vi } from 'vitest';

import macro from 'vtk.js/Sources/macros';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkPointGaussianMapper from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper';
import {
  createWebGPUView,
  lookDownZ,
  replaceDevice,
  rgbaAt,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import vtkWebGPUGaussianPageStorage, {
  packGaussianTuples,
} from 'vtk.js/Sources/Rendering/WebGPU/GaussianPageStorage';
import {
  createDepthSorter,
  getDepthSortScratchBytes,
} from 'vtk.js/Sources/Rendering/WebGPU/PointGaussianMapper/depthSorter';
import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import vtkWebGPUSourceOverTranslucentPass from 'vtk.js/Sources/Rendering/WebGPU/SourceOverTranslucentPass';
import { allowLogs } from 'vtk.js/Sources/Testing/logging';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

async function setup(gc, options) {
  const register = gc.registerResource;
  const renderWindow = register(vtkRenderWindow.newInstance());
  const renderer = register(vtkRenderer.newInstance({ background: [0, 0, 0] }));
  renderWindow.addRenderer(renderer);
  const view = await createWebGPUView(gc, renderWindow, 65);
  const translucentPass = register(
    vtkWebGPUSourceOverTranslucentPass.newInstance()
  );
  view.setRenderPasses([
    register(vtkWebGPUForwardPass.newInstance({ translucentPass })),
  ]);
  const camera = lookDownZ(renderer, 1);
  const mapper = register(
    vtkPointGaussianMapper.newInstance({ emissive: false })
  );
  const actor = register(vtkActor.newInstance());
  actor.setMapper(mapper);
  renderer.addActor(actor);
  const storage = register(vtkWebGPUGaussianPageStorage.newInstance(options));
  storage.attachDevice(view.getDevice());
  const viewMapper = () => view.getViewNodeFor(mapper);
  return {
    renderWindow,
    renderer,
    view,
    camera,
    mapper,
    actor,
    storage,
    viewMapper,
  };
}

async function waitForOrder(scene) {
  scene.renderWindow.render();
  let result = scene.viewMapper()?.getDepthSortResult();
  while (!result) {
    await new Promise(requestAnimationFrame);
    result = scene.viewMapper()?.getDepthSortResult();
  }
  return result;
}

// Copies count slots of a sort output to the CPU, expecting no validation
// error.
async function readSlots(device, buffer, count) {
  device.pushErrorScope('validation');
  const readback = device.createBuffer({
    size: count * 4,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  try {
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(buffer.getHandle(), 0, readback, 0, count * 4);
    device.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    return new Uint32Array(readback.getMappedRange().slice(0));
  } finally {
    readback.destroy();
    expect(await device.popErrorScope()).toBeNull();
  }
}

async function readOrder(scene) {
  const result = await waitForOrder(scene);
  return readSlots(
    scene.view.getDevice().getHandle(),
    result.buffer,
    result.count
  );
}

// A sorter whose workspace for these sizes is prepared and validated.
async function createReadySorter(view, storage, sizes, maxScratchBytes) {
  let wake;
  const sorter = createDepthSorter(view.getDevice(), () => wake?.());
  while (true) {
    const progressed = new Promise((resolve) => {
      wake = resolve;
    });
    if (
      sorter.prepare(storage.getBuffer().getHandle(), ...sizes, maxScratchBytes)
    ) {
      return sorter;
    }
    await progressed;
  }
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'computes one stable order across pages, compact workgroups and edits',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await setup(gc, { pageCount: 3, pageTupleCount: 300 });
      const { storage, mapper, camera, actor } = scene;
      const a = storage.allocatePage();
      storage.allocatePage(); // unused gap
      const b = storage.allocatePage();
      const heights = new Map();

      function write(page, start, zs) {
        storage.writeTuples(
          page,
          start,
          packGaussianTuples({
            count: zs.length,
            positions: zs.flatMap((z) => [0, 0, z]),
            opacities: zs.map(() => 0),
          })
        );
        zs.forEach((z, index) => heights.set(page * 300 + start + index, z));
      }

      write(
        a,
        3,
        Array.from({ length: 281 }, (_, i) => ((i * 71) % 37) - 18)
      );
      write(
        b,
        5,
        Array.from({ length: 277 }, (_, i) => ((i * 53) % 37) - 18)
      );
      const earth = 6378137;
      actor.setPosition(earth, 0, 0);
      camera.setFocalPoint(earth, 0, 0);
      const eye = (z) => camera.setPosition(earth, 0, z);
      const origins = [0, 0, 0];
      const slots = [
        ...Array.from({ length: 277 }, (_, i) => 605 + i),
        ...Array.from({ length: 281 }, (_, i) => 3 + i),
      ];
      const cpu = (z) =>
        Uint32Array.from(
          slots
            .slice()
            .sort(
              (l, r) =>
                (z - heights.get(r) - origins[Math.floor(r / 300)]) ** 2 -
                (z - heights.get(l) - origins[Math.floor(l / 300)]) ** 2
            )
        );
      const gpuSort = { onFallback: vi.fn() };
      mapper.setPreparedPointPages({
        storage,
        gpuSort,
        ranges: Uint32Array.of(b, 5, 277, a, 3, 281),
      });

      eye(50);
      expect(await readOrder(scene)).toEqual(cpu(50));
      camera.setFocalPoint(earth, 1, 0);
      expect(await readOrder(scene)).toEqual(cpu(50));

      eye(-50);
      expect(await readOrder(scene)).toEqual(cpu(-50));

      write(b, 5, [22]);
      expect(await readOrder(scene)).toEqual(cpu(-50));
      origins[b] = -6;
      storage.setPageOrigin(b, [0, 0, origins[b]]);
      expect(await readOrder(scene)).toEqual(cpu(-50));

      storage.releasePage(b);
      expect(storage.allocatePage()).toBe(b);
      origins[b] = 0;
      write(b, 5, [24]);
      expect(await readOrder(scene)).toEqual(cpu(-50));
      expect(gpuSort.onFallback).not.toHaveBeenCalled();

      // These squared distances differ by 1 around 1e8, below one ULP
      // for an uncentered Float32 key. The common reference preserves it.
      storage.writeTuples(
        a,
        3,
        packGaussianTuples({
          count: 2,
          positions: [0, 0, 10000, 1, 0, 10000],
          opacities: [0, 0],
        })
      );
      mapper.setPreparedPointPages({
        storage,
        gpuSort,
        ranges: Uint32Array.of(a, 3, 2),
      });
      eye(0);
      expect(await readOrder(scene)).toEqual(Uint32Array.of(4, 3));

      // Moving the reference point must not change a near-tie's order.
      // The two farthest squared distances are 100 and 100 + 2^-20,
      // which need more precision than one Float32 key can retain.
      storage.writeTuples(
        a,
        3,
        packGaussianTuples({
          count: 3,
          positions: [0, 0, 1, 0, 0, 10, 1 / 1024, 0, 10],
          opacities: [0, 0, 0],
        })
      );
      for (const ranges of [
        Uint32Array.of(a, 3, 3),
        Uint32Array.of(a, 4, 2, a, 3, 1),
      ]) {
        mapper.setPreparedPointPages({ storage, gpuSort, ranges });
        expect(await readOrder(scene)).toEqual(Uint32Array.of(5, 4, 3));
      }
      mapper.setPreparedPointPages({
        storage,
        gpuSort,
        ranges: Uint32Array.of(a, 3, 2),
      });

      // Screen/view Z would place slot 4 first, radial distance puts 3 first.
      storage.writeTuples(
        a,
        3,
        packGaussianTuples({
          count: 2,
          positions: [4, 0, 9, 0, 0, 9.5],
          opacities: [0, 0],
        })
      );
      expect(await readOrder(scene)).toEqual(Uint32Array.of(3, 4));
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'sorts by the distances that the model transform of the camera leaves',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const count = 64;
      const scene = await setup(gc, { pageCount: 1, pageTupleCount: count });
      const { storage, mapper, camera, actor } = scene;
      const points = Array.from({ length: count }, (_, i) => [
        ((i * 37) % 101) / 10,
        ((i * 53) % 97) / 10,
        ((i * 71) % 89) / 10,
      ]);
      const page = storage.allocatePage();
      const origin = [3, -2, 1];
      storage.setPageOrigin(page, origin);
      storage.writeTuples(
        page,
        0,
        packGaussianTuples({
          count,
          positions: points.flat(),
          opacities: points.map(() => 0),
        })
      );
      actor.setPosition(5, -3, 2);
      actor.rotateZ(30);
      const eye = [4, 7, 60];
      camera.setPosition(...eye);
      mapper.setPreparedPointPages({
        storage,
        ranges: Uint32Array.of(page, 0, count),
        gpuSort: {},
      });
      const farthestFirst = (transform) => {
        const matrix = mat4.transpose([], actor.getMatrix());
        if (transform) mat4.multiply(matrix, transform, matrix);
        const distances = points.map((point) =>
          vec3.distance(
            eye,
            vec3.transformMat4([], vec3.add([], point, origin), matrix)
          )
        );
        return Uint32Array.from(points.keys()).sort(
          (left, right) => distances[right] - distances[left]
        );
      };
      const turned = mat4.fromTranslation([], [1, 2, 100]);
      mat4.rotateX(turned, turned, 2);
      for (const transform of [
        mat4.fromScaling([], [1, 1, 10]),
        turned,
        null,
      ]) {
        camera.setModelTransformMatrix(transform);
        expect(await readOrder(scene)).toEqual(farthestFirst(transform));
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'uses the compute order for source-over and preserves CPU fallback',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await setup(gc, { pageCount: 2, pageTupleCount: 1 });
      const { storage, mapper, camera } = scene;
      const a = storage.allocatePage();
      const b = storage.allocatePage();
      const tuple = (z, color) =>
        packGaussianTuples({
          count: 1,
          positions: [0, 0, z],
          scales: [0.3, 0.3, 0.3],
          opacities: [0.5],
          colors: [...color, 1],
        });
      storage.writeTuples(a, 0, tuple(0.25, [1, 0, 0]));
      storage.writeTuples(b, 0, tuple(-0.25, [0, 0, 1]));
      const ranges = Uint32Array.of(a, 0, 1, b, 0, 1);
      const order = gc.registerResource(
        vtkDataArray.newInstance({ values: Uint32Array.of(b, a) })
      );
      const onFallback = vi.fn();
      const pixel = async () => {
        scene.renderWindow.render();
        await scene.view.getDevice().onSubmittedWorkDone();
        const {
          colorValues: data,
          width,
          height,
        } = await scene.view.getPixelsAsync();
        return rgbaAt({ data, width, height }, 32, 32);
      };
      mapper.setPreparedPointPages({ storage, order });
      const red = await pixel();
      expect(red[0]).toBeGreaterThan(red[2] + 50);
      mapper.setPreparedPointPages({
        storage,
        ranges,
        gpuSort: { onFallback },
      });
      await waitForOrder(scene);
      expect(await pixel()).toEqual(red);
      camera.setPosition(0, 0, -10);
      const blue = await pixel();
      expect(blue[2]).toBeGreaterThan(blue[0] + 50);
      expect(onFallback).not.toHaveBeenCalled();

      order.setData(Uint32Array.of(a, b));
      mapper.setPreparedPointPages({
        storage,
        ranges,
        order,
        gpuSort: { maxScratchBytes: 0, onFallback },
      });
      expect(await pixel()).toEqual(blue);
      expect(onFallback).toHaveBeenCalledOnce();

      // Explicit device loss drops the compute result and page storage's
      // next generation must be populated before an order can be drawn.
      mapper.setPreparedPointPages({ storage, ranges, gpuSort: {} });
      await waitForOrder(scene);
      expect(await pixel()).toEqual(blue);
      const lost = scene.view.getDevice().getHandle().lost;
      const viewLost = new Promise((resolve) =>
        scene.view.onDeviceLost(resolve)
      );
      allowLogs('warn', /WebGPU device lost/);
      allowLogs('warn', /GPU sort requires uploaded pages/);
      scene.view.getDevice().getHandle().destroy();
      await Promise.all([lost, viewLost]);
      const ready = new Promise((resolve) => {
        const subscription = scene.view.onInitialized(() => {
          subscription.unsubscribe();
          resolve();
        });
      });
      scene.view.initialize();
      await ready;
      expect((await pixel()).slice(0, 3)).toEqual([0, 0, 0]);
      storage.attachDevice(scene.view.getDevice());
      storage.writeTuples(a, 0, tuple(0.25, [1, 0, 0]));
      storage.writeTuples(b, 0, tuple(-0.25, [0, 0, 1]));
      await waitForOrder(scene);
      expect(await pixel()).toEqual(blue);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'draws with a prevalidated caller-owned workspace and no CPU order',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await setup(gc, { pageCount: 1, pageTupleCount: 2 });
      const { storage, mapper, view } = scene;
      storage.allocatePage();
      storage.writeTuples(
        0,
        0,
        packGaussianTuples({ count: 2, positions: [0, 0, 0.25, 0, 0, -0.25] })
      );
      const maxScratchBytes = 16 * 1024;
      // Test the same asynchronous, readiness-driven preparation that hosts
      // can run while displaying different prepared pages.
      const sorter = await createReadySorter(
        view,
        storage,
        [2, 1, 1],
        maxScratchBytes
      );
      try {
        mapper.setPreparedPointPages({
          storage,
          ranges: Uint32Array.of(0, 0, 2),
          gpuSort: { preparedSorter: sorter, maxScratchBytes },
        });
        expect(await readOrder(scene)).toEqual(Uint32Array.of(1, 0));
        // Without resortDistance the nearest distance is not read back.
        await view.getDevice().getHandle().queue.onSubmittedWorkDone();
        expect(sorter.getNearestDistance()).toBeNull();
      } finally {
        sorter.release();
      }
    } finally {
      gc.releaseResources();
    }
  }
);

// Two renderers, in the left and right half of the view, that draw one mapper
// from opposite sides with one caller-owned sorter. Red is nearer to the first
// eye and blue to the second.
async function setupSharedSorter(gc) {
  const scene = await setup(gc, { pageCount: 1, pageTupleCount: 2 });
  const { storage, mapper, view, renderWindow, renderer } = scene;
  storage.allocatePage();
  storage.writeTuples(
    0,
    0,
    packGaussianTuples({
      count: 2,
      positions: [0, 0, 0.25, 0, 0, -0.25],
      scales: [0.3, 0.3, 0.3, 0.3, 0.3, 0.3],
      opacities: [0.5, 0.5],
      colors: [1, 0, 0, 1, 0, 0, 1, 1],
    })
  );
  const behind = gc.registerResource(
    vtkRenderer.newInstance({ background: [0, 0, 0] })
  );
  renderWindow.addRenderer(behind);
  behind.addActor(scene.actor);
  lookDownZ(behind, 1).setPosition(0, 0, -10);
  renderer.setViewport(0, 0, 0.5, 1);
  behind.setViewport(0.5, 0, 1, 1);

  const maxScratchBytes = 16 * 1024;
  const sorter = await createReadySorter(
    view,
    storage,
    [2, 1, 1],
    maxScratchBytes
  );
  mapper.setPreparedPointPages({
    storage,
    ranges: Uint32Array.of(0, 0, 2),
    gpuSort: { preparedSorter: sorter, maxScratchBytes },
  });
  // For each renderer 1 if red is in front, -1 if blue is, and 0 if nothing
  // is drawn.
  const orders = async () => {
    renderWindow.render();
    const { colorValues: data, width, height } = await view.getPixelsAsync();
    return [16, 48].map((x) => {
      const [red, , blue] = rgbaAt({ data, width, height }, x, 32);
      return Math.sign(red - blue);
    });
  };
  const secondOrder = async () => {
    const node = view.getViewNodeFor(behind).getViewNodeFor(mapper);
    while (!node.getDepthSortResult()) {
      await new Promise(requestAnimationFrame);
    }
  };
  return { ...scene, behind, sorter, orders, secondOrder };
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'orders two renderers that share a caller-owned workspace',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { renderer, camera, behind, sorter, orders, secondOrder } =
        await setupSharedSorter(gc);
      try {
        // The first renderer has the prepared workspace from the first frame
        // on, the second one waits for its own.
        expect((await orders())[0]).toBe(1);
        await secondOrder();
        expect(await orders()).toEqual([1, -1]);
        expect(await orders()).toEqual([1, -1]);

        // The renderer that draws alone takes the workspace over.
        renderer.setDraw(false);
        behind.getActiveCamera().setPosition(0, 0, 10);
        expect((await orders())[1]).toBe(1);
        renderer.setDraw(true);
        camera.setPosition(0, 0, -10);
        expect(await orders()).toEqual([-1, 1]);
        expect(await orders()).toEqual([-1, 1]);
      } finally {
        sorter.release();
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'never draws the order another renderer wrote to a shared workspace',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { renderer, sorter, orders, secondOrder } =
        await setupSharedSorter(gc);
      try {
        renderer.setDraw(false);
        expect((await orders())[1]).toBe(-1);
        // The first renderer takes the workspace, and the second one has
        // none of its own yet.
        renderer.setDraw(true);
        expect(await orders()).toEqual([1, 0]);
        await secondOrder();
        expect(await orders()).toEqual([1, -1]);
      } finally {
        sorter.release();
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'draws nothing of a caller-owned workspace after its release',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await setup(gc, { pageCount: 1, pageTupleCount: 2 });
      const { storage, mapper, view, renderWindow } = scene;
      storage.allocatePage();
      storage.writeTuples(
        0,
        0,
        packGaussianTuples({ count: 2, positions: [0, 0, 0.25, 0, 0, -0.25] })
      );
      const ranges = Uint32Array.of(0, 0, 2);
      const maxScratchBytes = 16 * 1024;
      const sorter = await createReadySorter(
        view,
        storage,
        [2, 1, 1],
        maxScratchBytes
      );
      mapper.setPreparedPointPages({
        storage,
        ranges,
        gpuSort: { preparedSorter: sorter, maxScratchBytes },
      });
      expect(await readOrder(scene)).toEqual(Uint32Array.of(1, 0));

      mapper.setPreparedPointPages({ storage, ranges, gpuSort: {} });
      sorter.release();
      const device = view.getDevice().getHandle();
      device.pushErrorScope('validation');
      renderWindow.render();
      expect(await device.popErrorScope()).toBeNull();
      expect(await readOrder(scene)).toEqual(Uint32Array.of(1, 0));
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'quantized keys keep farthest-first order and stable ties',
  async () => {
    // Repeated heights make ties, which keep their caller order.
    const zs = Array.from({ length: 400 }, (_, i) => ((i * 71) % 37) - 18);
    const cpu = (eye) =>
      Uint32Array.from(
        zs
          .map((z, slot) => [slot, (eye - z) ** 2])
          .sort((l, r) => r[1] - l[1])
          .map(([slot]) => slot)
      );
    for (const keyBits of [16, 24]) {
      for (const keyMapping of ['log', 'reciprocal']) {
        const gc = testUtils.createGarbageCollector();
        try {
          const scene = await setup(gc, { pageCount: 1, pageTupleCount: 400 });
          const { storage, mapper, camera } = scene;
          const page = storage.allocatePage();
          storage.writeTuples(
            page,
            0,
            packGaussianTuples({
              count: zs.length,
              positions: zs.flatMap((z) => [0, 0, z]),
              opacities: zs.map(() => 0),
            })
          );
          camera.setClippingRange(1, 100);
          mapper.setPreparedPointPages({
            storage,
            ranges: Uint32Array.of(page, 0, zs.length),
            gpuSort: { keyBits, keyMapping },
          });
          for (const eye of [50, -30]) {
            camera.setPosition(0, 0, eye);
            expect(await readOrder(scene)).toEqual(cpu(eye));
          }
        } finally {
          gc.releaseResources();
        }
      }
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'keeps the last order for eye moves below the re-sort distance',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await setup(gc, { pageCount: 1, pageTupleCount: 2 });
      const { storage, mapper, camera, view } = scene;
      const page = storage.allocatePage();
      storage.writeTuples(
        page,
        0,
        packGaussianTuples({ count: 2, positions: [0, 0, 0, 1, 0, 0] })
      );
      // A caller-owned sorter makes the nearest distance observable.
      const maxScratchBytes = 16 * 1024;
      const sorter = await createReadySorter(
        view,
        storage,
        [2, 1, 1],
        maxScratchBytes
      );
      try {
        mapper.setPreparedPointPages({
          storage,
          ranges: Uint32Array.of(page, 0, 2),
          gpuSort: {
            preparedSorter: sorter,
            maxScratchBytes,
            resortDistance: 0.01,
          },
        });
        // Slot 0 is farther while the eye is right of x = 0.5.
        camera.setPosition(0.51, 0, 10);
        camera.setFocalPoint(0.51, 0, 0);
        expect(await readOrder(scene)).toEqual(Uint32Array.of(0, 1));
        const { queue } = view.getDevice().getHandle();
        while (sorter.getNearestDistance() === null) {
          scene.renderWindow.render();
          await queue.onSubmittedWorkDone();
        }
        expect(sorter.getNearestDistance()).toBeCloseTo(Math.hypot(0.49, 10));
        // 0.02 is within 1% of 10: the order is kept although it is stale.
        camera.setPosition(0.49, 0, 10);
        expect(await readOrder(scene)).toEqual(Uint32Array.of(0, 1));
        camera.setPosition(0.3, 0, 10);
        expect(await readOrder(scene)).toEqual(Uint32Array.of(1, 0));
      } finally {
        sorter.release();
        expect(sorter.getNearestDistance()).toBeNull();
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'sorts again after a jump that outran the measurement of the nearest distance',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await setup(gc, { pageCount: 1, pageTupleCount: 2 });
      const { storage, mapper, camera, view, renderWindow } = scene;
      const page = storage.allocatePage();
      storage.writeTuples(
        page,
        0,
        packGaussianTuples({ count: 2, positions: [0, 0, 0, 1, 0, 0] })
      );
      const maxScratchBytes = 16 * 1024;
      const sorter = await createReadySorter(
        view,
        storage,
        [2, 1, 1],
        maxScratchBytes
      );
      try {
        mapper.setPreparedPointPages({
          storage,
          ranges: Uint32Array.of(page, 0, 2),
          gpuSort: {
            preparedSorter: sorter,
            maxScratchBytes,
            resortDistance: 0.01,
          },
        });
        // Both frames are drawn before the distance measured for the first
        // one, 1000, can arrive.
        camera.setFocalPoint(0.51, 0, 0);
        camera.setPosition(0.51, 0, 1000);
        renderWindow.render();
        camera.setPosition(0.51, 0, 10);
        renderWindow.render();
        const { queue } = view.getDevice().getHandle();
        while (sorter.getNearestDistance() === null) {
          await queue.onSubmittedWorkDone();
        }
        expect(sorter.getNearestDistance()).toBeLessThanOrEqual(10.1);
        expect(await readOrder(scene)).toEqual(Uint32Array.of(0, 1));

        // Small against 1000, but not against 10.
        camera.setPosition(0.3, 0, 10);
        expect(await readOrder(scene)).toEqual(Uint32Array.of(1, 0));
      } finally {
        sorter.release();
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'forgets the nearest distance of the actor that had a shared workspace before',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const options = { pageCount: 1, pageTupleCount: 2 };
      const scene = await setup(gc, options);
      const { renderer, renderWindow, camera, view } = scene;
      const near = {
        storage: gc.registerResource(
          vtkWebGPUGaussianPageStorage.newInstance(options)
        ),
        mapper: gc.registerResource(
          vtkPointGaussianMapper.newInstance({ emissive: false })
        ),
        actor: gc.registerResource(vtkActor.newInstance()),
      };
      near.storage.attachDevice(view.getDevice());
      near.actor.setMapper(near.mapper);
      renderer.addActor(near.actor);

      const maxScratchBytes = 16 * 1024;
      const sorter = await createReadySorter(
        view,
        scene.storage,
        [2, 1, 1],
        maxScratchBytes
      );
      try {
        const gpuSort = {
          preparedSorter: sorter,
          maxScratchBytes,
          resortDistance: 0.01,
        };
        [
          [scene, -990],
          [near, 0],
        ].forEach(([{ storage, mapper }, z]) => {
          const page = storage.allocatePage();
          storage.writeTuples(
            page,
            0,
            packGaussianTuples({ count: 2, positions: [0, 0, z, 1, 0, z] })
          );
          mapper.setPreparedPointPages({
            storage,
            ranges: Uint32Array.of(page, 0, 2),
            gpuSort,
          });
        });
        const nearScene = {
          ...scene,
          viewMapper: () => view.getViewNodeFor(near.mapper),
        };
        // The far actor is drawn first and gets the shared workspace, the near
        // one sorts in a workspace of its own.
        camera.setFocalPoint(0.51, 0, 0);
        camera.setPosition(0.51, 0, 10);
        expect(await readOrder(nearScene)).toEqual(Uint32Array.of(0, 1));
        const { queue } = view.getDevice().getHandle();
        while (sorter.getNearestDistance() === null) {
          renderWindow.render();
          await queue.onSubmittedWorkDone();
        }
        expect(sorter.getNearestDistance()).toBeGreaterThan(999);

        // The near actor takes the workspace over. A movement that the far one
        // would have tolerated sorts it again.
        scene.actor.setVisibility(false);
        camera.setPosition(0.8, 0, 10);
        renderWindow.render();
        camera.setPosition(0.3, 0, 10);
        expect(await readOrder(nearScene)).toEqual(Uint32Array.of(1, 0));
      } finally {
        sorter.release();
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'keeps drawing the last order while the sort workspace grows',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await setup(gc, { pageCount: 2, pageTupleCount: 1000 });
      const { storage, mapper } = scene;
      const a = storage.allocatePage();
      const b = storage.allocatePage();
      const tuples = (count, z) =>
        packGaussianTuples({
          count,
          positions: Array.from({ length: count }, () => [0, 0, z]).flat(),
          scales: Array.from({ length: count * 3 }, () => 0.3),
          opacities: Array.from({ length: count }, () => 0.05),
        });
      storage.writeTuples(a, 0, tuples(10, 0));
      storage.writeTuples(b, 0, tuples(1000, -0.5));
      const gpuSort = {};
      mapper.setPreparedPointPages({
        storage,
        ranges: Uint32Array.of(a, 0, 10),
        gpuSort,
      });
      await waitForOrder(scene);
      const pixel = async () => {
        scene.renderWindow.render();
        const {
          colorValues: data,
          width,
          height,
        } = await scene.view.getPixelsAsync();
        return rgbaAt({ data, width, height }, 32, 32);
      };
      const lit = await pixel();
      expect(lit[0]).toBeGreaterThan(60);

      // Ten times more splats than the workspace holds: the first frame
      // draws the previous order instead of nothing.
      mapper.setPreparedPointPages({
        storage,
        ranges: Uint32Array.of(a, 0, 10, b, 0, 1000),
        gpuSort,
      });
      expect(await pixel()).toEqual(lit);
      // The mapper asks for the frame that draws the larger order.
      while (scene.viewMapper().getDepthSortResult().count !== 1010) {
        await new Promise(requestAnimationFrame);
      }
      expect((await pixel())[0]).toBeGreaterThan(lit[0]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'rebuilds the expanded sort workspace after device loss',
  async () => {
    const resources = testUtils.createGarbageCollector();
    const validationErrors = [];
    macro.setLoggerFunction('error', (...params) =>
      validationErrors.push(params.join(' '))
    );
    try {
      const fixture = await setup(resources, {
        pageCount: 2,
        pageTupleCount: 1000,
      });
      const { storage: pageStore, mapper: pointMapper } = fixture;
      const smallPage = pageStore.allocatePage();
      const largePage = pageStore.allocatePage();
      const pointTuples = (total, z) =>
        packGaussianTuples({
          count: total,
          positions: Array.from({ length: total }, () => [0, 0, z]).flat(),
          scales: new Array(total * 3).fill(0.3),
          opacities: new Array(total).fill(0.05),
        });
      const uploadPages = () => {
        pageStore.writeTuples(smallPage, 0, pointTuples(10, 0));
        pageStore.writeTuples(largePage, 0, pointTuples(1000, -0.5));
      };
      uploadPages();
      const onFallback = vi.fn();
      const gpuSort = { onFallback };
      pointMapper.setPreparedPointPages({
        storage: pageStore,
        ranges: Uint32Array.of(smallPage, 0, 10),
        gpuSort,
      });
      await waitForOrder(fixture);
      const centerPixel = async () => {
        fixture.renderWindow.render();
        const {
          colorValues: testData,
          width,
          height,
        } = await fixture.view.getPixelsAsync();
        return rgbaAt({ data: testData, width, height }, 32, 32);
      };
      const beforeGrowth = await centerPixel();

      // The larger sort still awaits validation when the device disappears.
      pointMapper.setPreparedPointPages({
        storage: pageStore,
        ranges: Uint32Array.of(smallPage, 0, 10, largePage, 0, 1000),
        gpuSort,
      });
      fixture.renderWindow.render();
      expect(fixture.viewMapper().getDepthSortResult().count).toBe(10);
      const previousDevice = fixture.view.getDevice();
      expect((await replaceDevice(fixture)).reason).toBe('destroyed');
      await previousDevice.getHandle().lost;
      expect(fixture.viewMapper().getDepthSortResult()).toBeNull();

      pageStore.attachDevice(fixture.view.getDevice());
      uploadPages();
      const gpuDevice = fixture.view.getDevice().getHandle();
      gpuDevice.pushErrorScope('validation');
      while ((await waitForOrder(fixture)).count !== 1010) {
        await new Promise(requestAnimationFrame);
      }
      const afterGrowth = await centerPixel();
      expect(await gpuDevice.popErrorScope()).toBeNull();
      expect(afterGrowth[0]).toBeGreaterThan(beforeGrowth[0]);
      expect(onFallback).not.toHaveBeenCalled();
      expect(validationErrors).toEqual([]);
    } finally {
      macro.setLoggerFunction('error', console.error);
      resources.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'reports device loss to pending and idle sorters',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      const fixture = await setup(resources, {
        pageCount: 1,
        pageTupleCount: 1000,
      });
      const { storage: pageStore, view: gpuView } = fixture;
      pageStore.allocatePage();
      const gpuBuffer = pageStore.getBuffer().getHandle();
      const scratchLimit = 1024 * 1024;
      const idleSorter = await createReadySorter(
        gpuView,
        pageStore,
        [10, 1, 1],
        scratchLimit
      );
      let notify;
      const nextSignal = () =>
        new Promise((resolve) => {
          notify = resolve;
        });
      const pendingSorter = createDepthSorter(gpuView.getDevice(), () =>
        notify?.()
      );
      try {
        while (true) {
          const signal = nextSignal();
          if (pendingSorter.prepare(gpuBuffer, 10, 1, 1, scratchLimit)) break;
          await signal;
        }
        const signal = nextSignal();
        expect(pendingSorter.prepare(gpuBuffer, 1000, 1, 1, scratchLimit)).toBe(
          false
        );
        const gpuDevice = gpuView.getDevice().getHandle();
        allowLogs('warn', /WebGPU device lost/);
        gpuDevice.destroy();
        await signal;
        await gpuDevice.lost;

        expect(pendingSorter.getFailure()).toMatch(/device was lost/);
        expect(() =>
          pendingSorter.prepare(gpuBuffer, 1000, 1, 1, scratchLimit)
        ).toThrow(/device was lost/);
        expect(idleSorter.getFailure()).toMatch(/device was lost/);
      } finally {
        pendingSorter.release();
        idleSorter.release();
      }
    } finally {
      resources.releaseResources();
    }
  }
);

// A sorter for the first slots of a page of 1000 splats, which become nearer to
// the eye from slot to slot. The scratch budget holds just these splats unless
// it is given. encode() takes the first slots of the draw ranges, and settled()
// resolves with the next progress that the sorter signals.
async function setupSorter(gc, scratchBytes) {
  const { storage, view } = await setup(gc, {
    pageCount: 1,
    pageTupleCount: 1000,
  });
  const maxScratchBytes =
    scratchBytes ?? getDepthSortScratchBytes(view.getDevice(), 1000, 1, 1);
  const page = storage.allocatePage();
  storage.writeTuples(
    page,
    0,
    packGaussianTuples({
      count: 1000,
      positions: Array.from({ length: 1000 }, (_, i) => [0, 0, i]).flat(),
    })
  );
  const device = view.getDevice().getHandle();
  let wake;
  const settled = () =>
    new Promise((resolve) => {
      wake = resolve;
    });
  const sorter = createDepthSorter(view.getDevice(), () => wake?.());
  const encode = (count, starts = [0]) => {
    const encoder = device.createCommandEncoder();
    const order = sorter.encode(
      encoder,
      storage.getBuffer().getHandle(),
      count,
      1000,
      Uint32Array.from(starts.flatMap((i) => [i, page * 1000 + i])),
      new Float32Array(8),
      [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      [0, 0, -2000],
      { maxScratchBytes }
    );
    device.queue.submit([encoder.finish()]);
    return order;
  };
  const encodeWhenReady = async (count) => {
    while (true) {
      const progressed = settled();
      const order = encode(count);
      if (order) return order;
      await progressed;
    }
  };
  return { device, sorter, settled, encode, encodeWhenReady };
}

const slotsUpTo = (count) => Uint32Array.from({ length: count }, (_, i) => i);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'keeps the drawn order alive while the workspace grows twice',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const maxScratchBytes = 1024 * 1024;
      const { device, sorter, settled, encode, encodeWhenReady } =
        await setupSorter(gc, maxScratchBytes);
      try {
        const first = await encodeWhenReady(10);
        expect(await readSlots(device, first, 10)).toEqual(slotsUpTo(10));

        // The first replacement validates without writing an order, and the
        // second growth starts before any frame could use it.
        const validated = settled();
        expect(encode(100)).toBeNull();
        await validated;
        expect(encode(1000)).toBeNull();
        expect(await readSlots(device, first, 10)).toEqual(slotsUpTo(10));
        expect(sorter.getScratchBytes()).toBeLessThanOrEqual(
          2 * maxScratchBytes
        );
      } finally {
        sorter.release();
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'sorts from the third frame of a stream that adds a range to each frame',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { device, sorter, settled, encode, encodeWhenReady } =
        await setupSorter(gc);
      try {
        await encodeWhenReady(400);
        const progressed = settled();
        expect(encode(410, [0, 400])).toBeNull();
        await progressed;
        const order = encode(420, [0, 400, 410]);
        expect(await readSlots(device, order, 420)).toEqual(slotsUpTo(420));
      } finally {
        sorter.release();
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'sorts while splats keep arriving close to the scratch budget',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      // The budget holds 1000 splats, less than one and a half times 700.
      const { device, sorter, settled, encode, encodeWhenReady } =
        await setupSorter(gc);
      try {
        await encodeWhenReady(700);
        let count = 700;
        let order = null;
        while (!order && count < 1000) {
          count += 20;
          const progressed = settled();
          order = encode(count);
          if (!order) await progressed;
        }
        expect(count).toBeLessThan(1000);
        expect(await readSlots(device, order, count)).toEqual(slotsUpTo(count));
      } finally {
        sorter.release();
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'sorts while splats arrive faster than workspaces are validated',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { device, sorter, settled, encode, encodeWhenReady } =
        await setupSorter(gc, 1024 * 1024);
      try {
        await encodeWhenReady(10);
        // Both are far more splats than the drawn workspace holds.
        expect(encode(100)).toBeNull();
        const validated = settled();
        expect(encode(101)).toBeNull();
        await validated;
        const order = encode(102);
        expect(order).not.toBeNull();
        expect(await readSlots(device, order, 102)).toEqual(slotsUpTo(102));
      } finally {
        sorter.release();
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'never draws a kept order over slots outside the current ranges',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await setup(gc, { pageCount: 2, pageTupleCount: 1000 });
      const { storage, mapper } = scene;
      const a = storage.allocatePage();
      const b = storage.allocatePage();
      const tuples = (count, x, opacity) =>
        packGaussianTuples({
          count,
          positions: Array.from({ length: count }, () => [x, 0, 0]).flat(),
          scales: Array.from({ length: count * 3 }, () => 0.05),
          opacities: Array.from({ length: count }, () => opacity),
        });
      storage.writeTuples(a, 0, tuples(10, 0, 0.5));
      storage.writeTuples(b, 0, tuples(500, 0.7, 0.05));
      storage.writeTuples(b, 500, tuples(500, -0.7, 0.05));
      // A view of 65 pixels across two units: x = 0, 0.7 and -0.7 fall on
      // columns 32, 55 and 9.
      const lit = async () => {
        scene.renderWindow.render();
        const {
          colorValues: data,
          width,
          height,
        } = await scene.view.getPixelsAsync();
        return [32, 55, 9].map(
          (x) => rgbaAt({ data, width, height }, x, 32)[0] > 60
        );
      };
      // A kept order must not outlive a ranges change at any re-sort
      // distance, even though the eye does not move.
      const gpuSort = { resortDistance: 1 };
      mapper.setPreparedPointPages({
        storage,
        ranges: Uint32Array.of(a, 0, 10),
        gpuSort,
      });
      await waitForOrder(scene);
      expect(await lit()).toEqual([true, false, false]);

      // More splats than the workspace holds, none of them in page a: the
      // previous order cannot be drawn while the workspace grows.
      storage.releasePage(a);
      mapper.setPreparedPointPages({
        storage,
        ranges: Uint32Array.of(b, 0, 1000),
        gpuSort,
      });
      expect(await lit()).toEqual([false, false, false]);
      while (scene.viewMapper().getDepthSortResult()?.count !== 1000) {
        await new Promise(requestAnimationFrame);
      }
      expect(await lit()).toEqual([false, true, true]);

      // A shrunk range re-sorts at once.
      mapper.setPreparedPointPages({
        storage,
        ranges: Uint32Array.of(b, 0, 500),
        gpuSort,
      });
      expect(await lit()).toEqual([false, true, false]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'draws the CPU order whenever the compute order is missing',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await setup(gc, { pageCount: 1, pageTupleCount: 10 });
      const { storage, mapper } = scene;
      const page = storage.allocatePage();
      storage.writeTuples(
        page,
        0,
        packGaussianTuples({
          count: 10,
          positions: Array.from({ length: 10 }, () => [0, 0, 0]).flat(),
          scales: Array.from({ length: 30 }, () => 0.3),
          opacities: Array.from({ length: 10 }, () => 0.05),
        })
      );
      const ranges = Uint32Array.of(page, 0, 10);
      const order = gc.registerResource(
        vtkDataArray.newInstance({
          values: Uint32Array.from({ length: 10 }, (_, slot) => slot),
        })
      );
      const pixel = async () => {
        scene.renderWindow.render();
        const {
          colorValues: data,
          width,
          height,
        } = await scene.view.getPixelsAsync();
        return rgbaAt({ data, width, height }, 32, 32);
      };
      mapper.setPreparedPointPages({ storage, order });
      const shown = await pixel();
      expect(shown[0]).toBeGreaterThan(60);

      // A sort that cannot run waits for a CPU order, then draws the one it
      // drew before.
      const unsortable = { maxScratchBytes: 0, onFallback: () => {} };
      mapper.setPreparedPointPages({ storage, ranges, gpuSort: unsortable });
      expect((await pixel()).slice(0, 3)).toEqual([0, 0, 0]);
      mapper.setPreparedPointPages({
        storage,
        ranges,
        order,
        gpuSort: unsortable,
      });
      expect(await pixel()).toEqual(shown);

      // After an empty sorted set, the first frame of a larger one draws the
      // CPU order while its workspace is created.
      mapper.setPreparedPointPages({
        storage,
        ranges: Uint32Array.of(page, 0, 0),
        gpuSort: {},
      });
      expect((await waitForOrder(scene)).count).toBe(0);
      expect((await pixel()).slice(0, 3)).toEqual([0, 0, 0]);
      mapper.setPreparedPointPages({ storage, ranges, order, gpuSort: {} });
      expect(await pixel()).toEqual(shown);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'measures the nearest distance again after the ranges change',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await setup(gc, { pageCount: 2, pageTupleCount: 2 });
      const { storage, mapper, camera, view } = scene;
      const far = storage.allocatePage();
      const near = storage.allocatePage();
      storage.writeTuples(
        far,
        0,
        packGaussianTuples({ count: 2, positions: [0, 0, -990, 1, 0, -990] })
      );
      storage.writeTuples(
        near,
        0,
        packGaussianTuples({ count: 2, positions: [0, 0, 0, 1, 0, 0] })
      );
      const maxScratchBytes = 16 * 1024;
      const sorter = await createReadySorter(
        view,
        storage,
        [2, 1, 2],
        maxScratchBytes
      );
      try {
        const gpuSort = {
          preparedSorter: sorter,
          maxScratchBytes,
          resortDistance: 0.01,
        };
        camera.setPosition(0.51, 0, 10);
        camera.setFocalPoint(0.51, 0, 0);
        mapper.setPreparedPointPages({
          storage,
          ranges: Uint32Array.of(far, 0, 2),
          gpuSort,
        });
        await readOrder(scene);
        const { queue } = view.getDevice().getHandle();
        while (sorter.getNearestDistance() === null) {
          scene.renderWindow.render();
          await queue.onSubmittedWorkDone();
        }
        expect(sorter.getNearestDistance()).toBeGreaterThan(999);

        // The splats now drawn are a hundred times nearer. Until their
        // distance is measured, an eye move that the far splats would have
        // tolerated re-sorts.
        mapper.setPreparedPointPages({
          storage,
          ranges: Uint32Array.of(near, 0, 2),
          gpuSort,
        });
        scene.renderWindow.render();
        camera.setPosition(0.3, 0, 10);
        scene.renderWindow.render();
        expect(await readOrder(scene)).toEqual(
          Uint32Array.of(near * 2 + 1, near * 2)
        );
      } finally {
        sorter.release();
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'allocates a fresh workspace after a GPU sort fails',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await setup(gc, { pageCount: 1, pageTupleCount: 2 });
      const { storage, mapper, view } = scene;
      const page = storage.allocatePage();
      storage.writeTuples(
        page,
        0,
        packGaussianTuples({ count: 2, positions: [0, 0, 0.25, 0, 0, -0.25] })
      );
      const ranges = Uint32Array.of(page, 0, 2);
      const device = view.getDevice().getHandle();
      const createBuffer = device.createBuffer.bind(device);
      // A storage buffer cannot also be mapped for reading, so the first
      // workspace fails validation.
      const invalid = vi
        .spyOn(device, 'createBuffer')
        .mockImplementation((descriptor) =>
          createBuffer(
            descriptor.label === 'gaussianKeysA'
              ? {
                  ...descriptor,
                  usage: GPUBufferUsage.STORAGE | GPUBufferUsage.MAP_READ,
                }
              : descriptor
          )
        );
      try {
        const reason = new Promise((resolve) => {
          mapper.setPreparedPointPages({
            storage,
            ranges,
            gpuSort: { onFallback: resolve },
          });
        });
        scene.renderWindow.render();
        expect(typeof (await reason)).toBe('string');
      } finally {
        invalid.mockRestore();
      }
      mapper.setPreparedPointPages({ storage, ranges, gpuSort: {} });
      expect(await readOrder(scene)).toEqual(Uint32Array.of(1, 0));
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'quantized keys cover an explicit distance range',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const zs = Array.from({ length: 64 }, (_, i) => ((i * 23) % 64) - 32);
      const scene = await setup(gc, { pageCount: 1, pageTupleCount: 64 });
      const { storage, mapper, camera } = scene;
      const page = storage.allocatePage();
      storage.writeTuples(
        page,
        0,
        packGaussianTuples({
          count: zs.length,
          positions: zs.flatMap((z) => [0, 0, z]),
          opacities: zs.map(() => 0),
        })
      );
      // A clipping range that reaches none of the splats, as a host with
      // its own projection matrix may set.
      camera.setPosition(0, 0, 50);
      camera.setClippingRange(0.001, 0.002);
      mapper.setPreparedPointPages({
        storage,
        ranges: Uint32Array.of(page, 0, zs.length),
        gpuSort: { keyBits: 16, distanceRange: [1, 200] },
      });
      const farthestFirst = Uint32Array.from(
        zs
          .map((z, slot) => [slot, z])
          .sort((left, right) => left[1] - right[1])
          .map(([slot]) => slot)
      );
      expect(await readOrder(scene)).toEqual(farthestFirst);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'reports prepared pages without a storage instead of throwing',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await setup(gc, { pageCount: 1, pageTupleCount: 2 });
      const errors = [];
      macro.setLoggerFunction('error', (...args) =>
        errors.push(args.join(' '))
      );
      macro.setLoggerFunction('warn', () => {});
      try {
        scene.mapper.setPreparedPointPages({
          ranges: Uint32Array.of(0, 0, 1),
          gpuSort: {},
        });
        expect(() => scene.renderWindow.render()).not.toThrow();
        expect(errors.join()).toContain('require a page storage');
      } finally {
        macro.setLoggerFunction('error', console.error);
        macro.setLoggerFunction('warn', console.warn);
      }
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'fades prepared page ranges without sorting or writing tuples again',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const scene = await setup(gc, { pageCount: 2, pageTupleCount: 1 });
      const { storage, mapper, view } = scene;
      const red = storage.allocatePage();
      const blue = storage.allocatePage();
      // The centers of columns 16 and 48 of the 65 pixels across two units.
      const offset = 32 / 65;
      const tuple = (x, color) =>
        packGaussianTuples({
          count: 1,
          positions: [x, 0, 0],
          scales: [0.1, 0.1, 0.1],
          opacities: [0.8],
          colors: [...color, 1],
        });
      storage.writeTuples(red, 0, tuple(-offset, [1, 0, 0]));
      storage.writeTuples(blue, 0, tuple(offset, [0, 0, 1]));
      const ranges = Uint32Array.of(red, 0, 1, blue, 0, 1);
      const gpuSort = {};
      const publish = (...opacities) =>
        mapper.setPreparedPointPages({
          storage,
          ranges,
          gpuSort,
          ...(opacities.length
            ? { rangeOpacities: Float32Array.from(opacities) }
            : {}),
        });
      // The red and blue channels at the two splat centers.
      const levels = async () => {
        scene.renderWindow.render();
        const {
          colorValues: data,
          width,
          height,
        } = await view.getPixelsAsync();
        return [
          rgbaAt({ data, width, height }, 16, 32)[0],
          rgbaAt({ data, width, height }, 48, 32)[2],
        ];
      };
      publish();
      const sorted = await waitForOrder(scene);
      const full = await levels();
      expect(full[0]).toBeGreaterThan(190);
      expect(full[1]).toBe(full[0]);

      const device = view.getDevice().getHandle();
      const write = vi.spyOn(device.queue, 'writeBuffer');
      try {
        publish(0.5, 1);
        const half = await levels();
        expect(Math.abs(half[0] - full[0] / 2)).toBeLessThanOrEqual(2);
        expect(half[1]).toBe(full[1]);

        publish(0, 0.25);
        const quarter = await levels();
        expect(quarter[0]).toBe(0);
        expect(Math.abs(quarter[1] - full[1] / 4)).toBeLessThanOrEqual(2);

        publish(1, 1);
        expect(await levels()).toEqual(full);

        expect(scene.viewMapper().getDepthSortResult()).toBe(sorted);
        const tuples = storage.getBuffer().getHandle();
        const written = write.mock.calls.map(([buffer]) => buffer);
        expect(written).not.toContain(tuples);
        const offsetBytes = write.mock.calls
          .filter(([buffer]) => buffer.label === 'pageOffsets')
          .map(([, , data]) => data.byteLength);
        expect(offsetBytes).toEqual([32, 32, 32]);
      } finally {
        write.mockRestore();
      }

      // With power opacity the range opacity scales the blended alpha.
      mapper.setUsePowerOpacity(true);
      publish();
      const power = await levels();
      publish(0.5, 1);
      const powerHalf = await levels();
      expect(power[0]).toBeGreaterThan(190);
      expect(Math.abs(powerHalf[0] - power[0] / 2)).toBeLessThanOrEqual(2);
      expect(powerHalf[1]).toBe(power[1]);

      const errors = [];
      macro.setLoggerFunction('error', (...args) =>
        errors.push(args.join(' '))
      );
      try {
        publish(0.5);
        scene.renderWindow.render();
        expect(errors.join()).toContain('one Float32 value per range');
      } finally {
        macro.setLoggerFunction('error', console.error);
      }
    } finally {
      gc.releaseResources();
    }
  }
);
