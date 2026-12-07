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
