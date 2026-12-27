import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import * as macro from 'vtk.js/Sources/macros';
import vtkCellArray from 'vtk.js/Sources/Common/Core/CellArray';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkGlyph3DMapper from 'vtk.js/Sources/Rendering/Core/Glyph3DMapper';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkWebGPUGlyph3DMapper from 'vtk.js/Sources/Rendering/WebGPU/Glyph3DMapper';
import vtkWebGPUPolyDataMapper from 'vtk.js/Sources/Rendering/WebGPU/PolyDataMapper';
import { registerOverride } from 'vtk.js/Sources/Rendering/WebGPU/ViewNodeFactory';
import testUtils, {
  centerPixel,
  pixelAt,
} from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 64;
const RED = [255, 0, 0, 255];
const BLUE = [0, 0, 255, 255];

// Replaces the color shader of a cell array mapper by one of an application.
function setColorShader(cellMapper, { output, vertex = '', fragment }) {
  cellMapper
    .getShaderReplacements()
    .set('replaceShaderColor', (hash, pipeline) => {
      const vDesc = pipeline.getShaderDescription('vertex');
      if (output) {
        vDesc.addOutput(...output);
      }
      vDesc.setCode(vDesc.getCode().replace('//VTK::Color::Impl', vertex));
      const fDesc = pipeline.getShaderDescription('fragment');
      fDesc.setCode(fDesc.getCode().replace('//VTK::Color::Impl', fragment));
    });
}

// A mapper class of an application. Its nodes extend a class of the toolkit
// and draw with the given color shader.
function createMapper(gc, mapperClass, nodeClass, shader) {
  registerOverride(
    'vtkApplicationMapper',
    macro.newInstance((publicAPI, model, initialValues) => {
      nodeClass.extend(publicAPI, model, initialValues);
      const superCreate = publicAPI.createCellArrayMapper;
      publicAPI.createCellArrayMapper = () => {
        const cellMapper = superCreate();
        setColorShader(cellMapper, shader);
        return cellMapper;
      };
    }, 'vtkWebGPUApplicationMapper')
  );
  const newMapper = macro.newInstance((publicAPI, model, initialValues) => {
    mapperClass.extend(publicAPI, model, initialValues);
    model.classHierarchy.push('vtkApplicationMapper');
  }, 'vtkApplicationMapper');
  return gc.registerResource(newMapper());
}

function createPolyData(gc, points, { lines = [], polys = [] }) {
  const polyData = gc.registerResource(vtkPolyData.newInstance());
  polyData.getPoints().setData(Float32Array.from(points), 3);
  polyData.setLines(
    vtkCellArray.newInstance({ values: Uint32Array.from(lines) })
  );
  polyData.setPolys(
    vtkCellArray.newInstance({ values: Uint32Array.from(polys) })
  );
  return polyData;
}

// A square that fills the view of createScene()
function createSquare(gc, x) {
  return createPolyData(
    gc,
    [x - 1, -1, 0, x + 1, -1, 0, x + 1, 1, 0, x - 1, 1, 0],
    { polys: [4, 0, 1, 2, 3] }
  );
}

// An unlit actor in a view that shows two units around (x, 0, 0)
function createScene(gc, mapper, x = 0) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);

  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  renderer.addActor(actor);

  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(1);
  camera.setFocalPoint(x, 0, 0);
  camera.setPosition(x, 0, 4);
  camera.setClippingRange(1, 8);

  return {
    actor,
    view,
    async draw() {
      const capture = view.captureNextImage();
      renderWindow.render();
      return testUtils.getImageDataFromURI(await capture);
    },
  };
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU shaders of an application find the glyph by the instance index, with wide lines too',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const mapper = createMapper(gc, vtkGlyph3DMapper, vtkWebGPUGlyph3DMapper, {
      output: ['vec4<f32>', 'color'],
      vertex: 'output.color = glyphSSBO.values[input.instanceIndex].color;',
      fragment: 'diffuseColor = input.color;',
    });
    const centers = createPolyData(gc, [-0.5, 0, 0, 0.5, 0, 0], {});
    centers.getPointData().setScalars(
      vtkDataArray.newInstance({
        name: 'colors',
        numberOfComponents: 4,
        values: Uint8Array.from([...RED, ...BLUE]),
      })
    );
    mapper.setInputData(centers, 0);
    mapper.setInputData(
      createPolyData(gc, [0, -1, 0, 0, 1, 0], { lines: [2, 0, 1] }),
      1
    );
    mapper.setScaling(false);
    const { actor, draw } = createScene(gc, mapper);
    actor.getProperty().setLineWidth(4);

    const image = await draw();
    const row = Array.from({ length: SIZE }, (_, x) =>
      pixelAt(image, x, SIZE / 2)
    );
    const countPixels = (pixels, color) =>
      pixels.filter((pixel) => pixel.join() === color.join()).length;
    const [left, right] = [row.slice(0, SIZE / 2), row.slice(SIZE / 2)];
    expect(countPixels(left, RED), 'left glyph').toBeGreaterThan(0);
    expect(countPixels(left, BLUE), 'blue at the left glyph').toBe(0);
    expect(countPixels(right, BLUE), 'right glyph').toBeGreaterThan(0);
    expect(countPixels(right, RED), 'red at the right glyph').toBe(0);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU shaders of an application get the normals of a mesh without lighting',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const mapper = createMapper(gc, vtkMapper, vtkWebGPUPolyDataMapper, {
      fragment: 'diffuseColor = vec4<f32>(abs(input.normalVC), 1.0);',
    });
    const square = createSquare(gc, 0);
    square.getPointData().setNormals(
      vtkDataArray.newInstance({
        name: 'Normals',
        numberOfComponents: 3,
        values: Float32Array.from([1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0]),
      })
    );
    mapper.setInputData(square);
    const { draw } = createScene(gc, mapper);
    expect(centerPixel(await draw())).toEqual(RED);
  }
);

// Red where x is above 3 in the coordinates of the vertex buffer
const COLOR_BY_BUFFER = {
  output: ['f32', 'bufferX'],
  vertex: 'output.bufferX = vertexBC.x;',
  fragment: `
    let isRight = input.bufferX > 3.0;
    diffuseColor = vec4<f32>(f32(isRight), 0.0, f32(!isRight), 1.0);`,
};

const expectBlueAndRed = (image) =>
  expect([
    pixelAt(image, SIZE / 4, SIZE / 2),
    pixelAt(image, (3 * SIZE) / 4, SIZE / 2),
  ]).toEqual([BLUE, RED]);

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  ['model coordinates', 3, 0],
  ['world coordinates in a mesh that is only moved', 0, 3],
])(
  'WebGPU shaders of an application find %s in the vertex buffer',
  async (_, meshX, actorX) => {
    const gc = testUtils.createGarbageCollector();
    const mapper = createMapper(
      gc,
      vtkMapper,
      vtkWebGPUPolyDataMapper,
      COLOR_BY_BUFFER
    );
    mapper.setInputData(createSquare(gc, meshX));
    const { actor, draw } = createScene(gc, mapper, 3);
    actor.setPosition(actorX, 0, 0);
    expectBlueAndRed(await draw());
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU shaders that an application sets after the first frame find world coordinates in a moved mesh',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const square = createSquare(gc, 0);
    square.getPointData().setScalars(
      vtkDataArray.newInstance({
        name: 'values',
        values: Float32Array.from([0, 0, 0, 0]),
      })
    );
    const mapper = gc.registerResource(vtkMapper.newInstance());
    mapper.setInputData(square);
    mapper.setScalarVisibility(false);
    const { actor, view, draw } = createScene(gc, mapper, 3);
    actor.setPosition(3, 0, 0);
    await draw();

    view
      .getViewNodeFor(mapper)
      .getChildren()
      .forEach((cellMapper) => setColorShader(cellMapper, COLOR_BY_BUFFER));
    // a mesh with scalars needs another pipeline
    mapper.setScalarVisibility(true);
    expectBlueAndRed(await draw());
  }
);
