import { expect, it } from 'vitest';

import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkPointGaussianMapper from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper';
import {
  capture,
  createWebGPUView,
  lookDownZ,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import vtkWebGPUGaussianPageStorage, {
  packGaussianTuples,
} from 'vtk.js/Sources/Rendering/WebGPU/GaussianPageStorage';
import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import vtkWebGPUSourceOverTranslucentPass from 'vtk.js/Sources/Rendering/WebGPU/SourceOverTranslucentPass';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 96;
// A parallel scale of 1 shows 48 pixels per unit.
const PIXEL = 1 / 48;

// One white splat per [x, y, sigma, opacity] in a black view, sigma and
// positions in pixels from the view center.
async function createScene(gc, splats, options = {}) {
  const register = gc.registerResource;
  const renderWindow = register(vtkRenderWindow.newInstance());
  const renderer = register(vtkRenderer.newInstance({ background: [0, 0, 0] }));
  renderWindow.addRenderer(renderer);
  const view = await createWebGPUView(gc, renderWindow, SIZE);
  const translucentPass = register(
    vtkWebGPUSourceOverTranslucentPass.newInstance()
  );
  view.setRenderPasses([
    register(vtkWebGPUForwardPass.newInstance({ translucentPass })),
  ]);
  lookDownZ(renderer, 1);
  const storage = register(
    vtkWebGPUGaussianPageStorage.newInstance({ pageTupleCount: splats.length })
  );
  storage.attachDevice(view.getDevice());
  const page = storage.allocatePage();
  const write = (values) =>
    storage.writeTuples(
      page,
      0,
      packGaussianTuples({
        count: values.length,
        positions: values.flatMap(([x, y]) => [x * PIXEL, y * PIXEL, 0]),
        scales: values.flatMap(([, , sigma]) => [
          sigma * PIXEL,
          sigma * PIXEL,
          sigma * PIXEL,
        ]),
        opacities: values.map(([, , , opacity]) => opacity),
      })
    );
  write(splats);
  const mapper = register(
    vtkPointGaussianMapper.newInstance({
      emissive: false,
      anisotropic: true,
      boundScale: 6,
      ...options,
    })
  );
  mapper.setPreparedPointPages({
    storage,
    ranges: Uint32Array.of(page, 0, splats.length),
  });
  const actor = register(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  renderer.addActor(actor);
  return { renderWindow, view, mapper, write };
}

const red = ({ data }) =>
  Array.from({ length: data.length / 4 }, (_, i) => data[i * 4]);
const sum = (values) => values.reduce((total, value) => total + value, 0);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'an alpha cutoff drops invisible splats and tails without changing visible pixels',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      // A clearly visible splat and one whose peak alpha is below 1/255.
      const scene = await createScene(gc, [
        [-20, 0, 4, 0.6],
        [20, 0, 4, 0.003],
      ]);
      const full = red(await capture(scene));
      scene.mapper.setAlphaCutoff(1 / 255);
      const cut = red(await capture(scene));

      const differences = full.map((value, i) => Math.abs(value - cut[i]));
      expect(Math.max(...differences)).toBeLessThanOrEqual(1);
      // Only the faint splat and the outermost tail of the bright one are
      // removed, at most one level each.
      expect(sum(differences)).toBeLessThan(0.05 * sum(full));
      expect(full[48 * SIZE + 68]).toBeGreaterThan(0);
      expect(cut[48 * SIZE + 68]).toBe(0);
      // The bright splat keeps its center value.
      expect(cut[48 * SIZE + 28]).toBe(full[48 * SIZE + 28]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'keeps power-opacity pixels within quantization error after clipping',
  async () => {
    const resources = testUtils.createGarbageCollector();
    try {
      // Use disjoint footprints to identify each pixel by grid cell.
      const alphas = [
        0.003, 0.006, 0.01, 0.02, 0.03, 0.05, 0.08, 0.12, 0.2, 0.4, 0.7, 1, 1.5,
        4, 20, 500,
      ];
      const fixture = await createScene(
        resources,
        alphas.map((alpha, index) => [
          (index % 4) * 24 - 36,
          Math.floor(index / 4) * 24 - 36,
          2,
          alpha,
        ]),
        { usePowerOpacity: true }
      );
      // Flip the grid vertically for image coordinates.
      const cellOpacity = (pixel) =>
        alphas[
          Math.floor((pixel % SIZE) / 24) +
            4 * (3 - Math.floor(pixel / (SIZE * 24)))
        ];
      const pointActor = fixture.renderWindow.getRenderers()[0].getActors()[0];
      for (const actorOpacity of [1, 0.5]) {
        pointActor.getProperty().setOpacity(actorOpacity);
        fixture.mapper.setAlphaCutoff(0);
        const unclipped = red(await capture(fixture));
        fixture.mapper.setAlphaCutoff(1 / 255);
        const clipped = red(await capture(fixture));
        expect(sum(unclipped)).toBeGreaterThan(1000);
        unclipped.forEach((value, i) => {
          // The steepest kernels can round two byte values apart.

          const tolerance = cellOpacity(i) > 1 ? 2 : 1;
          expect(Math.abs(value - clipped[i])).toBeLessThanOrEqual(tolerance);
        });
      }
    } finally {
      resources.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'screen dilation keeps sub-pixel splats visible with their integrated opacity',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      // Sub-pixel splats a fraction of a pixel apart in x.
      const offsets = [0, 0.25, 0.5];
      const scene = await createScene(
        gc,
        offsets.map((dx, i) => [(i - 1) * 24 + 0.5 + dx, 0.5, 0.15, 1])
      );
      const energy = (image, i) => {
        let total = 0;
        const values = red(image);
        for (let y = 40; y < 56; y++) {
          for (let x = 0; x < 16; x++) {
            total += values[y * SIZE + 48 + (i - 1) * 24 - 8 + x];
          }
        }
        return total;
      };

      const aliased = await capture(scene);
      const plain = offsets.map((_, i) => energy(aliased, i));
      // The Gaussian's integral in pixels times 255.
      const expected = 2 * Math.PI * 0.15 * 0.15 * 255;
      // Without dilation the footprint hits a pixel center or it does not.
      expect(Math.max(...plain) - Math.min(...plain)).toBeGreaterThan(
        0.5 * expected
      );

      scene.mapper.setScreenDilation(0.3);
      const filtered = await capture(scene);
      for (let i = 0; i < offsets.length; i++) {
        expect(energy(filtered, i)).toBeGreaterThan(0.6 * expected);
        expect(energy(filtered, i)).toBeLessThan(1.5 * expected);
      }

      // Without compensation the dilated splat is as opaque as the original.
      scene.mapper.setScreenDilationCompensation(false);
      const thick = await capture(scene);
      expect(energy(thick, 0)).toBeGreaterThan(5 * expected);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'screen dilation widens splats beyond the edges into the view',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      // Tiny splats two pixels outside of each edge, widened to two pixels.
      const scene = await createScene(
        gc,
        [
          [50, 0.5, 0.01, 1],
          [-50, 0.5, 0.01, 1],
          [0.5, 50, 0.01, 1],
          [0.5, -50, 0.01, 1],
        ],
        { screenDilation: 4, screenDilationCompensation: false }
      );
      const image = await capture(scene);
      const values = red(image);
      const edges = [
        [SIZE - 1, SIZE / 2],
        [0, SIZE / 2],
        [SIZE / 2, 0],
        [SIZE / 2, SIZE - 1],
      ];
      edges.forEach(([x, y]) => {
        expect(values[y * SIZE + x]).toBeGreaterThan(60);
      });

      // A low-pass filter turns the offscreen test off. This one is too small
      // to change a pixel.
      scene.mapper.setLowpassMatrix(1e-20, 0, 1e-20);
      expect((await capture(scene)).data).toEqual(image.data);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'a minimum pixel radius skips small splats and keeps larger ones',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      // Drawn half extents of 24 and 1.8 pixels at the bound scale of 6.
      const scene = await createScene(gc, [
        [-20, 0, 4, 0.6],
        [20.5, 0.5, 0.3, 1],
      ]);
      const windowSum = (values, x) => {
        let total = 0;
        for (let y = 44; y < 53; y++) {
          for (let dx = -4; dx <= 4; dx++) {
            total += values[y * SIZE + x + dx];
          }
        }
        return total;
      };
      const full = red(await capture(scene));
      expect(windowSum(full, 68)).toBeGreaterThan(100);

      scene.mapper.setMinimumPixelRadius(2);
      const culled = red(await capture(scene));
      expect(windowSum(culled, 68)).toBe(0);
      expect(windowSum(culled, 28)).toBe(windowSum(full, 28));

      scene.mapper.setMinimumPixelRadius(1.5);
      expect(red(await capture(scene))).toEqual(full);
    } finally {
      gc.releaseResources();
    }
  }
);
