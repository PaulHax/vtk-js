import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/Profiles/Geometry';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPointGaussianMapper from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper';
import {
  capture,
  createPolyData,
  createWebGPUView,
  rgbaAt,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import vtkWebGPUSourceOverTranslucentPass from 'vtk.js/Sources/Rendering/WebGPU/SourceOverTranslucentPass';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const VIEW_SIZE = 65;
const CENTER = (VIEW_SIZE - 1) / 2;

function expectPixel(actual, expected, tolerance = 3) {
  expected.forEach((channel, i) => {
    expect(Math.abs(actual[i] - channel)).toBeLessThanOrEqual(tolerance);
  });
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'composites Gaussian point order against opaque depth with and without MSAA',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const register = gc.registerResource;
    try {
      const renderWindow = register(vtkRenderWindow.newInstance());
      const renderer = register(
        vtkRenderer.newInstance({ background: [0, 0, 0] })
      );
      renderWindow.addRenderer(renderer);

      const view = register(renderWindow.newAPISpecificView('WebGPU'));
      view.setContainer(testUtils.createRenderContainer(gc, VIEW_SIZE));
      view.setSize(VIEW_SIZE, VIEW_SIZE);
      renderWindow.addView(view);
      const initialized = new Promise((resolve) => {
        view.onInitialized(resolve);
      });
      view.initialize();
      await initialized;
      const device = view.getDevice().getHandle();

      const translucentPass = register(
        vtkWebGPUSourceOverTranslucentPass.newInstance()
      );
      const forwardPass = register(
        vtkWebGPUForwardPass.newInstance({ translucentPass })
      );
      view.setRenderPasses([forwardPass]);

      const points = register(vtkPolyData.newInstance());
      points.getPoints().setData(Float32Array.of(0, 0, 0.25, 0, 0, -0.25), 3);
      points.getPointData().addArray(
        register(
          vtkDataArray.newInstance({
            name: 'rgba',
            numberOfComponents: 4,
            values: Float32Array.of(1, 0, 0, 0.5, 0, 0, 1, 0.5),
          })
        )
      );
      const order = register(
        vtkDataArray.newInstance({ values: Uint32Array.of(0, 1) })
      );
      const gaussian = register(
        vtkPointGaussianMapper.newInstance({
          directColorArray: 'rgba',
          emissive: false,
          pointOrder: order,
          scaleFactor: 0.3,
        })
      );
      gaussian.setInputData(points);
      const splats = register(vtkActor.newInstance());
      splats.setMapper(gaussian);
      renderer.addActor(splats);

      const planeSource = register(
        vtkPlaneSource.newInstance({
          origin: [-0.75, -0.75, 0],
          point1: [0.75, -0.75, 0],
          point2: [-0.75, 0.75, 0],
        })
      );
      const planeMapper = register(vtkMapper.newInstance());
      planeMapper.setInputConnection(planeSource.getOutputPort());
      const occluder = register(vtkActor.newInstance());
      occluder.setMapper(planeMapper);
      const green = occluder.getProperty();
      green.setColor(0, 1, 0);
      green.setAmbient(1);
      green.setDiffuse(0);
      green.setLighting(false);

      const camera = renderer.getActiveCamera();
      camera.setParallelProjection(true);
      camera.setParallelScale(1);
      camera.setPosition(0, 0, 4);
      camera.setFocalPoint(0, 0, 0);
      camera.setClippingRange(0.1, 10);

      async function pixel(x = CENTER) {
        device.pushErrorScope('validation');
        const rgba = rgbaAt(await capture({ view, renderWindow }), x, CENTER);
        expect(await device.popErrorScope()).toBeNull();
        return rgba.slice(0, 3);
      }

      for (const samples of [1, 4, 1]) {
        view.setMultiSample(samples);
        order.setData(Uint32Array.of(0, 1));
        // Blue is explicitly drawn last even though it is further away.
        expectPixel(await pixel(), [64, 0, 128]);
        order.setData(Uint32Array.of(1, 0));
        expectPixel(await pixel(), [128, 0, 64]);
        renderer.addActor(occluder);
        expectPixel(await pixel(), [128, 127, 0]);
        renderer.removeActor(occluder);
      }

      // A later opaque-only viewport must preserve the first viewport's
      // resolved color while loading and resolving the shared MSAA attachment.
      const right = register(
        vtkRenderer.newInstance({ background: [0, 1, 0] })
      );
      right.setViewport(0.5, 0, 1, 1);
      renderer.setViewport(0, 0, 0.5, 1);
      renderWindow.addRenderer(right);
      view.setMultiSample(4);
      expectPixel(await pixel(16), [128, 0, 64]);
      expectPixel(await pixel(48), [0, 255, 0]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'composites Gaussian actors in renderer prop order after reordering',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const register = gc.registerResource;
    try {
      const renderWindow = register(vtkRenderWindow.newInstance());
      const renderer = register(
        vtkRenderer.newInstance({ background: [0, 0, 0] })
      );
      renderWindow.addRenderer(renderer);
      const view = await createWebGPUView(gc, renderWindow, VIEW_SIZE);
      const translucentPass = register(
        vtkWebGPUSourceOverTranslucentPass.newInstance()
      );
      view.setRenderPasses([
        register(vtkWebGPUForwardPass.newInstance({ translucentPass })),
      ]);

      // One half-opaque splat per actor at the origin, at height z.
      const addSplat = (z, rgb) => {
        const polyData = createPolyData(gc, [0, 0, z]);
        polyData.getPointData().addArray(
          register(
            vtkDataArray.newInstance({
              name: 'rgba',
              numberOfComponents: 4,
              values: Float32Array.of(...rgb, 0.5),
            })
          )
        );
        const mapper = register(
          vtkPointGaussianMapper.newInstance({
            directColorArray: 'rgba',
            emissive: false,
            scaleFactor: 0.3,
          })
        );
        mapper.setInputData(polyData);
        const actor = register(vtkActor.newInstance());
        actor.setMapper(mapper);
        renderer.addActor(actor);
        return actor;
      };
      // The red splat is in front, but each actor is composited in order.
      const red = addSplat(0.25, [1, 0, 0]);
      addSplat(-0.25, [0, 0, 1]);

      const camera = renderer.getActiveCamera();
      camera.setParallelProjection(true);
      camera.setParallelScale(1);
      camera.setPosition(0, 0, 4);
      camera.setFocalPoint(0, 0, 0);
      camera.setClippingRange(0.1, 10);
      const pixel = async () =>
        rgbaAt(await capture({ view, renderWindow }), CENTER, CENTER).slice(
          0,
          3
        );

      expectPixel(await pixel(), [64, 0, 128], 4);
      renderer.removeActor(red);
      renderer.addActor(red);
      expectPixel(await pixel(), [128, 0, 64], 4);
    } finally {
      gc.releaseResources();
    }
  }
);
