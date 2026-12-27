import { expect, it } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import macro from 'vtk.js/Sources/macros';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkPointGaussianMapper from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper';
import vtkPointSpriteMapper from 'vtk.js/Sources/Rendering/Core/PointSpriteMapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkStringArray from 'vtk.js/Sources/Common/Core/StringArray';
import {
  capture,
  createPolyData,
  createWebGPUView,
  lookDownZ,
  rgbaAt,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';

const SIZE = 60;

const dataArray = (values, numberOfComponents = 1, name = undefined) =>
  vtkDataArray.newInstance({ name, numberOfComponents, values });
const order = (...ids) => dataArray(Uint32Array.from(ids));

function createView(gc, renderWindow) {
  if (__VTK_TEST_WEBGPU__) {
    return createWebGPUView(gc, renderWindow, SIZE);
  }
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGL'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);
  return view;
}

// Two red points in the left half, drawn before a green one in the right half.
async function createScene(gc, mapper) {
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  const view = await createView(gc, renderWindow);
  lookDownZ(renderer, 1.5);

  const addPoints = (pointMapper, polyData) => {
    pointMapper.setInputData(polyData);
    pointMapper.setColorModeToDirectScalars();
    const actor = gc.registerResource(vtkActor.newInstance());
    actor.setMapper(gc.registerResource(pointMapper));
    actor.getProperty().setPointSize(9);
    renderer.addActor(actor);
    return polyData;
  };
  const polyData = addPoints(
    mapper,
    createPolyData(gc, [-1, -0.5, 0, -1, 0.5, 0], [255, 0, 0, 255, 0, 0])
  );
  const red = [1, 0, 0, 1];
  [
    dataArray(Float32Array.of(...red, ...red), 4, 'rgba'),
    dataArray(Float32Array.of(1, 0, 0, 1, 0, 0), 3, 'rgb'),
    dataArray(Uint8Array.of(255, 0, 0, 255, 255, 0, 0, 255), 4, 'bytes'),
    dataArray(Float32Array.from(red), 4, 'one tuple'),
    vtkStringArray.newInstance({
      name: 'strings',
      numberOfComponents: 4,
      values: [...red, ...red].map(String),
    }),
  ].forEach((array) => polyData.getPointData().addArray(array));
  addPoints(
    vtkPointGaussianMapper.newInstance({ emissive: false, scaleFactor: 0 }),
    createPolyData(gc, [1, 0, 0], [0, 255, 0])
  );

  // What two frames draw, and the errors that they log.
  const draw = async () => {
    const errors = [];
    macro.setLoggerFunction('error', (...args) => errors.push(args.join(' ')));
    try {
      renderWindow.render();
      // A change that corrects nothing makes the mapper look at its input again.
      mapper.modified();
      const image = await capture({ renderWindow, view });
      const isDrawn = (x, y, channel) => rgbaAt(image, x, y)[channel] > 100;
      return {
        points: [isDrawn(10, 20, 0), isDrawn(10, 40, 0)],
        otherActor: isDrawn(50, 30, 1),
        errors,
      };
    } finally {
      macro.setLoggerFunction('error', console.error);
    }
  };
  return { mapper, polyData, draw };
}

const ALL = { points: [true, true], otherActor: true, errors: [] };
const NOTHING = (setting) => ({
  points: [false, false],
  otherActor: true,
  errors: [expect.stringContaining(`${setting} requires`)],
});

const splats = { emissive: false, scaleFactor: 0.2 };
const points = { emissive: false, scaleFactor: 0 };

it.skipIf(__VTK_TEST_NO_WEBGL__ && !__VTK_TEST_WEBGPU__).each([
  ['splats with a missing color array', splats, 'missing'],
  ['splats with three color components', splats, 'rgb'],
  ['splats with byte colors', splats, 'bytes'],
  ['splats with too few colors', splats, 'one tuple'],
  [
    'ordered splats with too few colors',
    { ...splats, pointOrder: order(0, 1) },
    'one tuple',
  ],
  ['points with a missing color array', points, 'missing'],
  ['points with strings as colors', points, 'strings'],
])(
  'vtkPointGaussianMapper logs an error for %s and draws the rest of the scene',
  async (name, values, badArray) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { mapper, draw } = await createScene(
        gc,
        vtkPointGaussianMapper.newInstance({
          ...values,
          directColorArray: badArray,
        })
      );
      expect(await draw(), 'from the first frame on').toEqual(
        NOTHING('directColorArray')
      );
      mapper.setDirectColorArray('rgba');
      expect(await draw(), 'once corrected').toEqual(ALL);
      mapper.setDirectColorArray(badArray);
      expect(await draw(), 'after good frames').toEqual(
        NOTHING('directColorArray')
      );
      mapper.setScalarVisibility(false);
      expect((await draw()).errors, 'without colors').toEqual([]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__ && !__VTK_TEST_WEBGPU__).each([
  ['an unknown point', order(0, 2)],
  ['float ids', dataArray(Float32Array.of(0, 1))],
  ['two components', dataArray(Uint32Array.of(0, 1), 2)],
  ['no data array', Uint32Array.of(0, 1)],
])(
  'vtkPointGaussianMapper logs an error for an order with %s and draws the rest of the scene',
  async (name, badOrder) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { mapper, polyData, draw } = await createScene(
        gc,
        vtkPointGaussianMapper.newInstance({ ...splats, pointOrder: badOrder })
      );
      expect(await draw(), 'from the first frame on').toEqual(
        NOTHING('pointOrder')
      );
      mapper.setPointOrder(order(1, 0));
      expect(await draw(), 'once corrected').toEqual(ALL);
      mapper.setPointOrder(badOrder);
      expect(await draw(), 'after good frames').toEqual(NOTHING('pointOrder'));
      mapper.setPointOrder(null);
      expect(await draw(), 'without an order').toEqual(ALL);

      mapper.setPointOrder(order(1, 0));
      polyData.getVerts().setData(Uint32Array.of(1, 0, 1, 1));
      expect(await draw(), 'with verts cells').toEqual(NOTHING('pointOrder'));
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__ && !__VTK_TEST_WEBGPU__)(
  'vtkPointSpriteMapper logs an error for missing colors and draws the rest of the scene',
  async () => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { mapper, draw } = await createScene(
        gc,
        vtkPointSpriteMapper.newInstance({
          emissive: false,
          directColorArray: 'missing',
        })
      );
      expect(await draw()).toEqual(NOTHING('directColorArray'));
      mapper.setDirectColorArray('rgba');
      expect(await draw(), 'once corrected').toEqual(ALL);
    } finally {
      gc.releaseResources();
    }
  }
);
