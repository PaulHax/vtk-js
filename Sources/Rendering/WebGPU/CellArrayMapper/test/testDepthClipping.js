import { it, expect } from 'vitest';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkCellArray from 'vtk.js/Sources/Common/Core/CellArray';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import testUtils, { centerPixel } from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 64;
const RED = [255, 0, 0, 255];
const GREEN = [0, 255, 0, 255];

function createScene(gc) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);
  const camera = renderer.getActiveCamera();

  return {
    renderer,
    // Look along -z from the origin.
    setCamera(clippingRange, parallelProjection) {
      camera.setParallelProjection(parallelProjection);
      camera.setParallelScale(1);
      camera.setViewAngle(60);
      camera.setPosition(0, 0, 0);
      camera.setFocalPoint(0, 0, -1);
      camera.setClippingRange(...clippingRange);
    },
    async draw() {
      const capture = view.captureNextImage();
      renderWindow.render();
      return testUtils.getImageDataFromURI(await capture);
    },
  };
}

// An unlit actor of one polygon or one line, with the given coincident offset.
function createActor(gc, points, color, offset = 0) {
  const polyData = gc.registerResource(vtkPolyData.newInstance());
  polyData.getPoints().setData(Float32Array.from(points.flat()), 3);
  const cells = vtkCellArray.newInstance({
    values: Uint32Array.from([points.length, ...points.keys()]),
  });
  if (points.length === 2) {
    polyData.setLines(cells);
  } else {
    polyData.setPolys(cells);
  }
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputData(polyData);
  mapper.setResolveCoincidentTopologyToPolygonOffset();
  mapper.setRelativeCoincidentTopologyPolygonOffsetParameters(0, offset);
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  actor.getProperty().setColor(...color);
  return actor;
}

const squareAt = (distance) => [
  [-0.5, -0.5, -distance],
  [0.5, -0.5, -distance],
  [0.5, 0.5, -distance],
  [-0.5, 0.5, -distance],
];

function countDrawnPixels({ data }) {
  let count = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] > 127) {
      count++;
    }
  }
  return count;
}

it.skipIf(!__VTK_TEST_WEBGPU__).each([-2, 0, 2])(
  'Test WebGPU meshes with coincident offset %d are clipped at the clipping range',
  async (offset) => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, setCamera, draw } = createScene(gc);
    setCamera([5, 15], true);

    const drawnAt = {};
    for (const distance of [3, 5, 10, 15, 17]) {
      const actor = createActor(gc, squareAt(distance), [1, 0, 0], offset);
      renderer.addActor(actor);
      drawnAt[distance] = countDrawnPixels(await draw()) > 0;
      renderer.removeActor(actor);
    }
    // The offset does not move a surface on the near or far plane out of view.
    expect(drawnAt).toEqual({
      3: false,
      5: true,
      10: true,
      15: true,
      17: false,
    });
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU coincident offsets put a surface before or behind a coplanar one',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, setCamera, draw } = createScene(gc);
    setCamera([5, 15], true);

    const centerColor = async (firstOffset, secondOffset) => {
      renderer.removeAllActors();
      renderer.addActor(createActor(gc, squareAt(10), [1, 0, 0], firstOffset));
      renderer.addActor(createActor(gc, squareAt(10), [0, 1, 0], secondOffset));
      return centerPixel(await draw());
    };
    expect(await centerColor(0, 0), 'the last one is on top').toEqual(GREEN);
    expect(await centerColor(-2, 0), 'toward the viewer').toEqual(RED);
    expect(await centerColor(0, 2), 'away from the viewer').toEqual(RED);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU meshes that pass the camera are clipped at the near plane',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, setCamera, draw } = createScene(gc);
    const far = 1e6;
    setCamera([0.1, far], false);

    // A floor under the camera that ends far behind it. It covers the view
    // from the horizon to the bottom, whatever its offset.
    const floor = [
      [-far, -1, -far],
      [far, -1, -far],
      [far, -1, far],
      [-far, -1, far],
    ];
    for (const offset of [0, -2, 2]) {
      const actor = createActor(gc, floor, [1, 0, 0], offset);
      renderer.addActor(actor);
      expect(
        countDrawnPixels(await draw()) / (SIZE * SIZE),
        `the part of the view that a floor with offset ${offset} covers`
      ).toBeCloseTo(0.5, 1);
      renderer.removeActor(actor);
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each([1, 6])(
  'Test WebGPU lines with width %d are clipped at the near plane',
  async (lineWidth) => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, setCamera, draw } = createScene(gc);

    // The line comes toward the viewer under the camera. At a distance d it is
    // at -0.2 / d, so it leaves the view at a distance of 0.35.
    const line = [
      [0.001, -0.2, -100],
      [0.001, -0.2, -0.3],
    ];
    const actor = createActor(gc, line, [1, 0, 0]);
    actor.getProperty().setLineWidth(lineWidth);
    renderer.addActor(actor);

    const getLastRow = async (near) => {
      setCamera([near, 1000], false);
      const { data, width, height } = await draw();
      let row = height - 1;
      while (row > 0 && data[(row * width + width / 2) * 4] < 128) {
        row--;
      }
      return row;
    };
    // The row of a point on the line at the given distance.
    const rowAt = (distance) =>
      (SIZE / 2) * (1 + 0.2 / distance / Math.tan(Math.PI / 6));

    expect(await getLastRow(0.1), 'the line reaches the bottom').toBe(SIZE - 1);
    const lastRow = await getLastRow(1);
    expect(lastRow).toBeGreaterThan(rowAt(1) - 2);
    expect(lastRow).toBeLessThan(rowAt(1) + lineWidth / 2 + 1);
  }
);
