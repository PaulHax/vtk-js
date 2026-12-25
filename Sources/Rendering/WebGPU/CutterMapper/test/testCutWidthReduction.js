import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkPlane from 'vtk.js/Sources/Common/DataModel/Plane';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkCutterMapper from 'vtk.js/Sources/Rendering/Core/CutterMapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 64;

// A white cut through a square that fills the view, with one canvas pixel for
// each unit. The cut goes through the center of the view.
function createScene(gc) {
  const source = gc.registerResource(
    vtkPlaneSource.newInstance({
      origin: [-SIZE, -SIZE, 0],
      point1: [SIZE, -SIZE, 0],
      point2: [-SIZE, SIZE, 0],
    })
  );
  const plane = gc.registerResource(vtkPlane.newInstance());
  const mapper = gc.registerResource(vtkCutterMapper.newInstance());
  mapper.setInputConnection(source.getOutputPort());
  mapper.setCutFunction(plane);
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);

  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  renderer.addActor(actor);
  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(SIZE / 2);
  camera.setPosition(0, 0, 10);
  camera.setClippingRange(1, 20);

  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);
  const forwardPass = gc.registerResource(vtkWebGPUForwardPass.newInstance());
  view.setRenderPasses([forwardPass]);

  // The brightness at each pixel, as rows of the picture.
  return async (normal, cutWidth, reduction, z = 0) => {
    plane.setNormal(normal);
    plane.setOrigin(0, 0, z);
    mapper.setCutWidth(cutWidth);
    forwardPass.setImageReductionFactor(reduction);
    const captured = view.captureNextImage();
    renderWindow.render();
    const { data } = await testUtils.getImageDataFromURI(await captured);
    return Array.from({ length: SIZE }, (_, y) =>
      Array.from({ length: SIZE }, (__, x) => data[4 * (y * SIZE + x)])
    );
  };
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU cuts are as wide with an image reduction factor',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const drawCut = createScene(gc);
    const isLit = (brightness) => brightness > 127;
    for (const reduction of [1, 2, 4]) {
      const vertical = await drawCut([1, 0, 0], 4, reduction);
      expect(
        vertical[SIZE / 4].filter(isLit).length,
        `vertical, factor ${reduction}`
      ).toBe(8);
      const horizontal = await drawCut([0, 1, 0], 4, reduction);
      expect(
        horizontal.filter((row) => isLit(row[SIZE / 4])).length,
        `horizontal, factor ${reduction}`
      ).toBe(8);
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU thin cuts have no gaps with an image reduction factor',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const drawCut = createScene(gc);
    for (const reduction of [1, 2, 4]) {
      const rows = await drawCut([1, 0.3, 0], 0.5, reduction);
      const gaps = rows.filter((row) => Math.max(...row) < 64);
      expect(gaps.length, `factor ${reduction}`).toBe(0);
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU cuts draw a surface in the cut plane and none that is parallel to it',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const drawCut = createScene(gc);
    const inPlane = await drawCut([0, 0, 1], 4, 1);
    expect(inPlane.flat().filter((brightness) => brightness < 128)).toEqual([]);
    const besidePlane = await drawCut([0, 0, 1], 4, 1, 0.01);
    expect(besidePlane.flat().filter((brightness) => brightness > 0)).toEqual(
      []
    );
  }
);
