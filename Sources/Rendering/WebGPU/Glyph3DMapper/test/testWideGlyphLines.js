import { it, expect } from 'vitest';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkCellArray from 'vtk.js/Sources/Common/Core/CellArray';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkGlyph3DMapper from 'vtk.js/Sources/Rendering/Core/Glyph3DMapper';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 64;
const GLYPHS = [
  { x: -0.6, scale: 0.5, color: [255, 0, 0] },
  { x: 0, scale: 1, color: [0, 255, 0] },
  { x: 0.6, scale: 1.5, color: [0, 0, 255] },
];

// A line through (x, 0, 0).
function createLine(gc, x, scale) {
  const line = gc.registerResource(vtkPolyData.newInstance());
  const [dx, dy] = [0.2 * scale, 0.07 * scale];
  line
    .getPoints()
    .setData(Float32Array.from([x - dx, -dy, 0, x + dx, dy, 0]), 3);
  line.setLines(
    vtkCellArray.newInstance({ values: Uint32Array.from([2, 0, 1]) })
  );
  return line;
}

function createActor(gc, mapper) {
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(gc.registerResource(mapper));
  actor.getProperty().setLighting(false);
  return actor;
}

function createGlyphActor(gc) {
  const centers = gc.registerResource(vtkPolyData.newInstance());
  centers
    .getPoints()
    .setData(Float32Array.from(GLYPHS.flatMap(({ x }) => [x, 0, 0])), 3);
  centers.getPointData().setScalars(
    vtkDataArray.newInstance({
      name: 'colors',
      numberOfComponents: 3,
      values: Uint8Array.from(GLYPHS.flatMap(({ color }) => color)),
    })
  );
  centers.getPointData().addArray(
    vtkDataArray.newInstance({
      name: 'scales',
      values: Float32Array.from(GLYPHS.map(({ scale }) => scale)),
    })
  );
  const mapper = vtkGlyph3DMapper.newInstance();
  mapper.setInputData(centers, 0);
  mapper.setInputData(createLine(gc, 0, 1), 1);
  mapper.setScaleArray('scales');
  return createActor(gc, mapper);
}

// One actor without a glyph mapper for each of the glyphs.
function createPlainActors(gc) {
  return GLYPHS.map(({ x, scale, color }) => {
    const mapper = vtkMapper.newInstance();
    mapper.setInputData(createLine(gc, x, scale));
    const actor = createActor(gc, mapper);
    actor.getProperty().setColor(...color.map((value) => value / 255));
    return actor;
  });
}

function createScene(gc, actors) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);
  actors.forEach((actor) => renderer.addActor(actor));

  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(1);
  camera.setPosition(0, 0, 4);
  camera.setClippingRange(1, 8);

  return {
    view,
    renderer,
    async draw(lineWidth) {
      actors.forEach((actor) => actor.getProperty().setLineWidth(lineWidth));
      const capture = view.captureNextImage();
      renderWindow.render();
      return testUtils.getImageDataFromURI(await capture);
    },
  };
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test WebGPU glyph lines are the lines of a mapper without glyphs',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const glyphs = createScene(gc, [createGlyphActor(gc)]);
    const plain = createScene(gc, createPlainActors(gc));

    for (const lineWidth of [6, 2.5, 1, 6]) {
      const { data } = await glyphs.draw(lineWidth);
      const { data: expected } = await plain.draw(lineWidth);
      let differentPixels = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (GLYPHS.some((_, c) => data[i + c] !== expected[i + c])) {
          differentPixels++;
        }
      }
      expect(differentPixels, `with line width ${lineWidth}`).toBe(0);
    }
  }
);

// 3.0000000000000004 is 3 as a 32 bit float.
it.skipIf(!__VTK_TEST_WEBGPU__).each([1, 3, 3.0000000000000004])(
  'Test WebGPU picks of glyph lines with width %d find the glyph',
  async (lineWidth) => {
    const gc = testUtils.createGarbageCollector();
    const { view, renderer, draw } = createScene(gc, [createGlyphActor(gc)]);
    await draw(lineWidth);

    // a column of pixels across the center of each glyph
    const picks = [];
    for (const { x } of GLYPHS) {
      const column = Math.floor((SIZE / 2) * (1 + x));
      const selection = await view
        .getSelector()
        .selectAsync(renderer, column, 0, column, SIZE - 1);
      picks.push(
        selection.map((node) => {
          const { compositeID, pixelCount } = node.getProperties();
          return { compositeID, pixelCount };
        })
      );
    }
    const pixelCount = Math.floor(lineWidth);
    expect(picks).toEqual([
      [{ compositeID: 0, pixelCount }],
      [{ compositeID: 1, pixelCount }],
      [{ compositeID: 2, pixelCount }],
    ]);
  }
);
