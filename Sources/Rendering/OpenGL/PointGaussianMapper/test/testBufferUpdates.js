import { it, expect, vi } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

import macro from 'vtk.js/Sources/macros';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkPointGaussianMapper from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper';
import {
  DISC,
  capture,
  countLitAlong,
  createPolyData,
  createScene,
  lookDownZ,
  rgbaAt,
  renderUploads,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';

// Two points with RGB colours and a scale array: positions upload as 6
// floats, colours as 8 bytes and radii as 2 floats.
function makeScene(gc) {
  const polyData = createPolyData(
    gc,
    [0, 0, 0, 1, 0, 0],
    [255, 0, 0, 0, 255, 0]
  );
  polyData.getPointData().addArray(
    vtkDataArray.newInstance({
      name: 'scale',
      values: Float64Array.from([0.5, 1]),
    })
  );
  const scene = createScene(
    gc,
    vtkPointGaussianMapper.newInstance({ scaleArray: 'scale' }),
    polyData,
    32
  );
  scene.renderer.resetCamera();
  scene.renderWindow.render();
  return { ...scene, rgb: polyData.getPointData().getScalars() };
}

// Counts, by buffer, what a change uploads on the next render.
function countUploads(scene) {
  return (change) => {
    change();
    const uploads = renderUploads(scene);
    return {
      positions: uploads.filter(
        (data) => data instanceof Float32Array && data.length === 6
      ).length,
      colors: uploads.filter((data) => data instanceof Uint8Array).length,
      radii: uploads.filter(
        (data) => data instanceof Float32Array && data.length === 2
      ).length,
    };
  };
}

const NONE = { positions: 0, colors: 0, radii: 0 };

it.skipIf(__VTK_TEST_NO_WEBGL__).each(['points', 'splats', 'ordered splats'])(
  'vtkPointGaussianMapper refreshes all %s after mixed dataset and array edits',
  async (mode) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const poly = createPolyData(gc, [-0.5, 0, 0], [255, 0, 0]);
      const mapper = vtkPointGaussianMapper.newInstance({
        scaleFactor: mode === 'points' ? 0 : 0.15,
        emissive: false,
        splatShaderCode: DISC,
        pointOrder:
          mode === 'ordered splats'
            ? gc.registerResource(
                vtkDataArray.newInstance({ values: Uint32Array.of(0) })
              )
            : null,
      });
      const scene = createScene(gc, mapper, poly, 60);
      scene.actor.getProperty().setPointSize(6);
      lookDownZ(scene.renderer, 1.5);
      expect(rgbaAt(await capture(scene), 20, 30).slice(0, 3)).toEqual([
        255, 0, 0,
      ]);

      poly.getPoints().getData()[0] = 0.5;
      const colors = poly.getPointData().getScalars();
      colors.getData().set([0, 255, 0]);
      colors.modified();
      poly.modified();
      const moved = await capture(scene);
      expect(rgbaAt(moved, 20, 30).slice(0, 3)).toEqual([0, 0, 0]);
      expect(rgbaAt(moved, 40, 30).slice(0, 3)).toEqual([0, 255, 0]);

      colors.getData().set([0, 0, 255]);
      poly.modified();
      expect(rgbaAt(await capture(scene), 40, 30).slice(0, 3)).toEqual([
        0, 0, 255,
      ]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'vtkPointGaussianMapper changes that no buffer depends on upload nothing',
  () => {
    const gc = testUtils.createGarbageCollector();
    const scene = makeScene(gc);
    const { mapper, actor } = scene;
    const uploadsSince = countUploads(scene);

    expect(uploadsSince(() => actor.getProperty().setPointSize(9))).toEqual(
      NONE
    );
    expect(
      uploadsSince(() =>
        actor.setUserMatrix([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1])
      )
    ).toEqual(NONE);
    expect(uploadsSince(() => mapper.setScaleFactor(2))).toEqual(NONE);
    expect(uploadsSince(() => mapper.setBoundScale(1.5))).toEqual(NONE);
    expect(uploadsSince(() => mapper.setLowpassMatrix(1e-4, 0, 1e-4))).toEqual(
      NONE
    );
    expect(uploadsSince(() => mapper.setEmissive(false))).toEqual(NONE);
    expect(uploadsSince(() => mapper.setSplatShaderCode(DISC))).toEqual(NONE);

    const unread = vtkDataArray.newInstance({
      name: 'unread',
      values: Float32Array.of(1, 2),
    });
    scene.polyData.getPointData().addArray(unread);
    expect(
      uploadsSince(() => unread.modified()),
      'an array no buffer reads'
    ).toEqual(NONE);

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'vtkPointGaussianMapper uploads only the buffer whose source changed',
  () => {
    const gc = testUtils.createGarbageCollector();
    const scene = makeScene(gc);
    const { polyData, rgb, mapper } = scene;
    const uploadsSince = countUploads(scene);

    expect(
      uploadsSince(() => mapper.setScaleFactor(0)),
      'simple points need no radii'
    ).toEqual(NONE);
    expect(
      uploadsSince(() => mapper.setScaleFactor(1)),
      'splats need their radii back'
    ).toEqual({ ...NONE, radii: 1 });
    expect(
      uploadsSince(() =>
        polyData.getPoints().setData(Float32Array.from([0, 0, 0, 2, 0, 0]), 3)
      )
    ).toEqual({ ...NONE, positions: 1 });
    expect(
      uploadsSince(() =>
        rgb.setData(Uint8Array.from([0, 0, 255, 255, 255, 0]), 3)
      )
    ).toEqual({ ...NONE, colors: 1 });

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'vtkPointGaussianMapper frees the colour buffer when scalars are hidden',
  () => {
    const gc = testUtils.createGarbageCollector();
    const tracker = testUtils.trackWebGLObjects();
    const { mapper, renderWindow } = makeScene(gc);

    const withColours = tracker.count();
    mapper.setScalarVisibility(false);
    renderWindow.render();
    expect(tracker.count()).toBe(withColours - 1);

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'vtkPointGaussianMapper redraws points edited in place once the polydata is modified',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const polyData = createPolyData(gc, [-1, 0, 0]);
    const scene = createScene(
      gc,
      vtkPointGaussianMapper.newInstance({ scaleFactor: 0 }),
      polyData,
      40
    );
    scene.actor.getProperty().setPointSize(4);
    lookDownZ(scene.renderer, 2);

    // 10 px per unit: x = -1 and x = 1 land on columns 10 and 30.
    expect(countLitAlong(await capture(scene), { column: 10 })).toBeGreaterThan(
      0
    );
    polyData.getPoints().getData()[0] = 1;
    polyData.modified();
    const image = await capture(scene);
    expect(countLitAlong(image, { column: 10 })).toBe(0);
    expect(countLitAlong(image, { column: 30 })).toBeGreaterThan(0);

    gc.releaseResources();
  }
);

// A filter whose output is one of the datasets it made before.
function createSwitch(dataSet) {
  const filter = {};
  macro.obj(filter);
  macro.algo(filter, {}, 0, 1);
  let current = dataSet;
  filter.requestData = (inData, outData) => {
    outData[0] = current;
  };
  filter.select = (next) => {
    current = next;
    filter.modified();
  };
  return filter;
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'vtkPointGaussianMapper draws an output that its filter made before',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const outputs = [-1, 1].map((x) => createPolyData(gc, [x, 0, 0]));
    const filter = createSwitch(outputs[1]);
    const scene = createScene(
      gc,
      vtkPointGaussianMapper.newInstance({ scaleFactor: 0 }),
      outputs[1],
      40
    );
    scene.mapper.setInputConnection(filter.getOutputPort());
    scene.actor.getProperty().setPointSize(4);
    lookDownZ(scene.renderer, 2);
    expect(countLitAlong(await capture(scene), { column: 30 })).toBe(4);

    filter.select(outputs[0]);
    const image = await capture(scene);
    expect(countLitAlong(image, { column: 10 })).toBe(4);
    expect(countLitAlong(image, { column: 30 })).toBe(0);

    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__).each([
  ['points', { scaleFactor: 0 }],
  ['splats', {}],
  ['ordered splats', { pointOrder: [0] }],
])(
  'vtkPointGaussianMapper refuses %s with missing colours in every frame',
  async (name, { pointOrder, ...values }) => {
    const gc = testUtils.createGarbageCollector();
    const mapper = vtkPointGaussianMapper.newInstance({
      scaleFactor: 0.15,
      emissive: false,
      splatShaderCode: DISC,
      ...values,
      ...(pointOrder && {
        pointOrder: gc.registerResource(
          vtkDataArray.newInstance({ values: Uint32Array.from(pointOrder) })
        ),
      }),
    });
    const scene = createScene(
      gc,
      mapper,
      createPolyData(gc, [0, 0, 0], [255, 0, 0]),
      60
    );
    scene.actor.getProperty().setPointSize(6);
    lookDownZ(scene.renderer, 1.5);
    const centre = async () => rgbaAt(await capture(scene), 30, 30).slice(0, 3);
    expect(await centre()).toEqual([255, 0, 0]);

    mapper.setDirectColorArray('missing');
    for (const frame of ['first', 'second']) {
      expect(() => scene.renderWindow.render(), frame).toThrow(
        'directColorArray'
      );
    }
    mapper.setDirectColorArray(null);
    expect(await centre()).toEqual([255, 0, 0]);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'vtkPointGaussianMapper draws its old input again after one that does not fit',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const small = createPolyData(gc, [0, 0, 0], [255, 0, 0]);
    const large = createPolyData(
      gc,
      Array.from({ length: 5 }, (_, i) => [1000 * i, 0, 0]).flat()
    );
    const filter = createSwitch(large);
    const mapper = vtkPointGaussianMapper.newInstance({
      scaleFactor: 0.15,
      emissive: false,
      splatShaderCode: DISC,
      pointOrder: gc.registerResource(
        vtkDataArray.newInstance({ values: Uint32Array.of(0) })
      ),
    });
    const scene = createScene(gc, mapper, small, 60);
    mapper.setInputConnection(filter.getOutputPort());
    filter.select(small);
    lookDownZ(scene.renderer, 1.5);
    // A device whose largest texture holds four points
    scene.view.initialize();
    const gl = scene.view.getContext();
    const getParameter = gl.getParameter.bind(gl);
    const limit = vi
      .spyOn(gl, 'getParameter')
      .mockImplementation((name) =>
        name === gl.MAX_TEXTURE_SIZE ? 2 : getParameter(name)
      );
    try {
      const before = await capture(scene);
      expect(rgbaAt(before, 30, 30).slice(0, 3)).toEqual([255, 0, 0]);

      filter.select(large);
      for (const frame of ['first', 'second']) {
        expect(() => scene.renderWindow.render(), frame).toThrow(
          'maximum data texture size'
        );
      }
      filter.select(small);
      expect((await capture(scene)).data).toEqual(before.data);
    } finally {
      limit.mockRestore();
      gc.releaseResources();
    }
  }
);
