import { expect, it, vi } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import { createWebGPUView } from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';
import vtkWebGPUPointPageStorage, {
  packPointTuples,
  TUPLE_BYTES,
} from 'vtk.js/Sources/Rendering/WebGPU/PointPageStorage';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

async function createDevice(gc) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const view = await createWebGPUView(gc, renderWindow, 16);
  return view.getDevice();
}

// The storage buffer's contents, copied back through a mappable buffer.
async function readStorage(device, storage) {
  const handle = device.getHandle();
  const size = storage.getByteLength();
  /* eslint-disable no-undef */
  const staging = handle.createBuffer({
    size,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const encoder = handle.createCommandEncoder();
  encoder.copyBufferToBuffer(
    storage.getBuffer().getHandle(),
    0,
    staging,
    0,
    size
  );
  handle.queue.submit([encoder.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  /* eslint-enable no-undef */
  const words = new Uint32Array(staging.getMappedRange().slice(0));
  staging.destroy();
  return words;
}

it('packs point tuples as float32 xyz and RGBA8', () => {
  const words = packPointTuples({
    count: 2,
    positions: [1.5, -2, 0.25, 3, 4, 5],
    colors: [255, 128, 1, 10, 20, 30],
    colorComponents: 3,
  });
  expect(words.byteLength).toBe(2 * TUPLE_BYTES);
  const xyz = new Float32Array(words.buffer);
  expect(Array.from(xyz.subarray(0, 3))).toEqual([1.5, -2, 0.25]);
  expect(Array.from(xyz.subarray(4, 7))).toEqual([3, 4, 5]);
  expect(words[3]).toBe(0xff0180ff);
  expect(words[7]).toBe(0xff1e140a);

  const rgba = packPointTuples({
    count: 1,
    positions: [0, 0, 0],
    colors: [1, 2, 3, 4],
  });
  expect(rgba[3]).toBe(0x04030201);
  const white = packPointTuples({ count: 1, positions: [0, 0, 0] });
  expect(white[3]).toBe(0xffffffff);
  expect(() =>
    packPointTuples({ count: 1, positions: [0, 0, 0], colorComponents: 2 })
  ).toThrow();
});

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU point pages write whole tuples, grow on the GPU and count generations',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const device = await createDevice(gc);
      const storage = gc.registerResource(
        vtkWebGPUPointPageStorage.newInstance({
          pageTupleCount: 4,
          pageCount: 2,
        })
      );
      expect(storage.isA('vtkWebGPUPointPageStorage')).toBe(true);
      expect(storage.isA('vtkWebGPUGaussianPageStorage')).toBe(false);
      expect(storage.getPageByteLength()).toBe(4 * TUPLE_BYTES);
      expect(storage.getLabel()).toBe('pointPages');
      expect(storage.getGeneration()).toBe(0);
      const a = storage.allocatePage();
      expect(() => storage.writeTuples(a, 0, new Uint32Array(4))).toThrow(
        'no device'
      );
      expect(storage.attachDevice(device)).toBe(1);
      expect(storage.attachDevice(device)).toBe(1);

      const tuples = packPointTuples({
        count: 3,
        positions: [1, 2, 3, 4, 5, 6, 7, 8, 9],
        colors: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
      });
      const write = vi.spyOn(device.getHandle().queue, 'writeBuffer');
      try {
        expect(storage.writeTuples(a, 1, tuples)).toBe(3 * TUPLE_BYTES);
        expect(storage.writeTuples(a, 0, new Float32Array(4))).toBe(
          TUPLE_BYTES
        );
        expect(write.mock.calls.map((call) => call[1])).toEqual([
          a * 4 * TUPLE_BYTES + TUPLE_BYTES,
          a * 4 * TUPLE_BYTES,
        ]);
      } finally {
        write.mockRestore();
      }
      expect(() => storage.writeTuples(a, 2, tuples)).toThrow('inside');
      expect(() => storage.writeTuples(a, 0, new Uint32Array(3))).toThrow(
        '16-byte'
      );
      expect(() => storage.writeTuples(a, 0, new Uint8Array(16))).toThrow(
        '16-byte'
      );
      expect(() => storage.writeTuples(1, 0, tuples)).toThrow('not allocated');

      const b = storage.allocatePage();
      storage.setPageOrigin(b, [1e7, 0.5, -3]);
      storage.writeTuples(b, 0, tuples);
      const before = await readStorage(device, storage);

      expect(storage.grow(3)).toBe(true);
      expect(storage.getGeneration()).toBe(1);
      expect(storage.getPageOrigin(b)).toEqual([1e7, 0.5, -3]);
      const after = await readStorage(device, storage);
      expect(after.length).toBe(3 * 4 * 4);
      expect(Array.from(after.subarray(0, before.length))).toEqual(
        Array.from(before)
      );
      expect(Array.from(after.subarray(4 * 4 + 0, 4 * 4 + 12))).toEqual(
        Array.from(tuples)
      );
      expect(storage.allocatePage()).toBe(2);
      expect(storage.allocatePage()).toBe(null);
      expect(() => storage.grow(2)).toThrow('shrink');

      storage.releaseGraphicsResources();
      expect(storage.getBuffer()).toBe(null);
      expect(storage.attachDevice(device)).toBe(2);
      const zeroed = await readStorage(device, storage);
      expect(zeroed.every((word) => word === 0)).toBe(true);
      expect(storage.isPageAllocated(b)).toBe(true);
    } finally {
      gc.releaseResources();
    }
  }
);
