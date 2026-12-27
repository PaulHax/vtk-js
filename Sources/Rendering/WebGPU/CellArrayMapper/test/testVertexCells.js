import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkCellArray from 'vtk.js/Sources/Common/Core/CellArray';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkGlyph3DMapper from 'vtk.js/Sources/Rendering/Core/Glyph3DMapper';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 64;
const RED = [255, 0, 0];
const GREEN = [0, 255, 0];

function createPolyData(gc, points, { verts = [], polys = [] }) {
  const polyData = gc.registerResource(vtkPolyData.newInstance());
  polyData.getPoints().setData(Float32Array.from(points), 3);
  polyData.setVerts(
    vtkCellArray.newInstance({ values: Uint32Array.from(verts) })
  );
  polyData.setPolys(
    vtkCellArray.newInstance({ values: Uint32Array.from(polys) })
  );
  return polyData;
}

// Draws the actor unlit in a view that shows x and y from -1 to 1, and returns
// the number of pixels of a color.
async function draw(gc, actor) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);
  actor.getProperty().setLighting(false);
  renderer.addActor(actor);

  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(1);
  camera.setPosition(0, 0, 4);
  camera.setClippingRange(1, 8);

  const capture = view.captureNextImage();
  renderWindow.render();
  const { data } = await testUtils.getImageDataFromURI(await capture);
  return (color) => {
    let pixels = 0;
    for (let i = 0; i < data.length; i += 4) {
      pixels += color.every((value, c) => data[i + c] === value) ? 1 : 0;
    }
    return pixels;
  };
}

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  [
    'meshes',
    'a cross of lines',
    9,
    (gc) => {
      const mapper = vtkMapper.newInstance();
      mapper.setInputData(
        createPolyData(gc, [-0.49, 0.01, 0, 0.51, 0.01, 0], {
          verts: [1, 0, 1, 1],
        })
      );
      return mapper;
    },
  ],
  [
    'glyphs',
    'one pixel',
    1,
    (gc) => {
      const mapper = vtkGlyph3DMapper.newInstance();
      mapper.setInputData(
        createPolyData(gc, [-0.49, 0.01, 0, 0.51, 0.01, 0], {}),
        0
      );
      mapper.setInputData(createPolyData(gc, [0, 0, 0], { verts: [1, 0] }), 1);
      mapper.setScaling(false);
      return mapper;
    },
  ],
])(
  'WebGPU %s draw each vertex cell as %s with a wide line width',
  async (_name, _shape, pixels, createMapper) => {
    const gc = testUtils.createGarbageCollector();
    const actor = gc.registerResource(vtkActor.newInstance());
    actor.setMapper(gc.registerResource(createMapper(gc)));
    actor.getProperty().setColor(1, 0, 0);
    actor.getProperty().setLineWidth(5);

    const count = await draw(gc, actor);
    expect(count(RED)).toBe(2 * pixels);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU meshes with visible edges draw a vertex cell in front of the surface that it is on',
  async () => {
    const gc = testUtils.createGarbageCollector();
    // The edges of the square are outside of the view.
    const polyData = createPolyData(
      gc,
      [-2, -2, 0, 2, -2, 0, 2, 2, 0, -2, 2, 0, 0.01, 0.01, 0],
      { verts: [1, 4], polys: [4, 0, 1, 2, 3] }
    );
    polyData.getCellData().setScalars(
      vtkDataArray.newInstance({
        name: 'colors',
        numberOfComponents: 3,
        values: Uint8Array.from([...RED, ...GREEN]),
      })
    );
    const mapper = gc.registerResource(vtkMapper.newInstance());
    mapper.setInputData(polyData);
    mapper.setScalarModeToUseCellData();
    mapper.setColorModeToDirectScalars();
    const actor = gc.registerResource(vtkActor.newInstance());
    actor.setMapper(mapper);
    actor.getProperty().setEdgeVisibility(true);

    const count = await draw(gc, actor);
    expect(count(RED)).toBe(1);
    expect(count(GREEN)).toBe(SIZE * SIZE - 1);
  }
);
