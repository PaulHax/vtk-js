import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkPointGaussianMapper from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import {
  capture,
  createPolyData,
  rgbaAt,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import vtkWebGPUSourceOverTranslucentPass from 'vtk.js/Sources/Rendering/WebGPU/SourceOverTranslucentPass';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 64;
const CENTER = SIZE / 2;

// One half-opaque splat at the origin, at height z, in its own actor.
function addSplat(gc, renderer, z, rgb) {
  const polyData = createPolyData(gc, [0, 0, z]);
  polyData.getPointData().addArray(
    gc.registerResource(
      vtkDataArray.newInstance({
        name: 'rgba',
        numberOfComponents: 4,
        values: Float32Array.of(...rgb, 0.5),
      })
    )
  );
  const mapper = gc.registerResource(
    vtkPointGaussianMapper.newInstance({
      directColorArray: 'rgba',
      emissive: false,
      scaleFactor: 0.3,
    })
  );
  mapper.setInputData(polyData);
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  renderer.addActor(actor);
  return actor;
}

function expectPixel(actual, expected, label) {
  expected.forEach((channel, i) => {
    expect(
      Math.abs(actual[i] - channel),
      `${label}: ${actual} versus ${expected}`
    ).toBeLessThanOrEqual(4);
  });
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU source-over follows the renderer prop order after reordering',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
      const renderer = gc.registerResource(
        vtkRenderer.newInstance({ background: [0, 0, 0] })
      );
      renderWindow.addRenderer(renderer);
      const view = gc.registerResource(
        renderWindow.newAPISpecificView('WebGPU')
      );
      view.setContainer(testUtils.createRenderContainer(gc, SIZE));
      renderWindow.addView(view);
      view.setSize(SIZE, SIZE);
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

      // The red splat is in front, but each actor is composited in order.
      const red = addSplat(gc, renderer, 0.25, [1, 0, 0]);
      addSplat(gc, renderer, -0.25, [0, 0, 1]);
      const camera = renderer.getActiveCamera();
      camera.setParallelProjection(true);
      camera.setParallelScale(1);
      camera.setFocalPoint(0, 0, 0);
      camera.setPosition(0, 0, 4);
      camera.setClippingRange(1, 8);
      const pixel = async () =>
        rgbaAt(await capture({ renderWindow, view }), CENTER, CENTER).slice(
          0,
          3
        );

      // Half blue over half red over black, then the reverse.
      expectPixel(await pixel(), [64, 0, 128], 'blue added last');
      renderer.removeActor(red);
      renderer.addActor(red);
      expectPixel(await pixel(), [128, 0, 64], 'red moved last');
    } finally {
      gc.releaseResources();
    }
  }
);
