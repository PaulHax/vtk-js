import { it, expect } from 'vitest';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkCellArray from 'vtk.js/Sources/Common/Core/CellArray';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 64;

// A horizontal and a vertical line that cross at the center of the view.
// getThickness() draws them with the given width, and returns the number of
// pixels across the horizontal and across the vertical line.
function createLines() {
  const gc = testUtils.createGarbageCollector();
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);

  const polyData = gc.registerResource(vtkPolyData.newInstance());
  polyData
    .getPoints()
    .setData(
      Float32Array.from([
        -0.9, 0.01, 0, 0.9, 0.01, 0, 0.01, -0.9, 0, 0.01, 0.9, 0,
      ]),
      3
    );
  polyData.setLines(
    vtkCellArray.newInstance({ values: Uint32Array.from([2, 0, 1, 2, 2, 3]) })
  );
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputData(polyData);
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  renderer.addActor(actor);

  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(1);
  camera.setPosition(0, 0, 4);
  camera.setClippingRange(1, 8);

  return {
    async getThickness(lineWidth) {
      actor.getProperty().setLineWidth(lineWidth);
      const capture = view.captureNextImage();
      renderWindow.render();
      const { data } = await testUtils.getImageDataFromURI(await capture);
      const isDrawn = (column, row) => data[(row * SIZE + column) * 4] > 127;
      const pixels = Array.from({ length: SIZE }, (_, i) => i);
      const side = SIZE / 4;
      return {
        horizontal: pixels.filter((row) => isDrawn(side, row)).length,
        vertical: pixels.filter((column) => isDrawn(column, side)).length,
      };
    },
  };
}

it.skipIf(!__VTK_TEST_WEBGPU__).each([[[1, 6, 1]], [[6, 1, 6]]])(
  'Test WebGPU lines follow a change of their width: %j',
  async (lineWidths) => {
    const lines = createLines();
    for (const lineWidth of lineWidths) {
      expect(await lines.getThickness(lineWidth)).toEqual({
        horizontal: lineWidth,
        vertical: lineWidth,
      });
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  // 1 as a 32 bit float
  [1.0000000001, 1],
  [2.5, 3],
  [3.5, 3],
])(
  'Test WebGPU horizontal and vertical lines are equally wide with width %d',
  async (lineWidth, thickness) => {
    expect(await createLines().getThickness(lineWidth)).toEqual({
      horizontal: thickness,
      vertical: thickness,
    });
  }
);
