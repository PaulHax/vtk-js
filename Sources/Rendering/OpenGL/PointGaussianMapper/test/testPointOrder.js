import { it, expect, vi } from 'vitest';
import { allowLogs } from 'vtk.js/Sources/Testing/logging';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import { FieldAssociations } from 'vtk.js/Sources/Common/DataModel/DataSet/Constants';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPointGaussianMapper from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper';
import vtkForwardPass from 'vtk.js/Sources/Rendering/OpenGL/ForwardPass';
import { createPointTextureBank } from 'vtk.js/Sources/Rendering/OpenGL/PointGaussianMapper/dataTextures';
import vtkRenderPass from 'vtk.js/Sources/Rendering/SceneGraph/RenderPass';
import {
  attributeIds,
  DISC,
  capture,
  countLitAlong,
  createPointSelector,
  createPolyData,
  createScene,
  lookDownZ,
  rgbaAt,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';

function useAlphaPass(scene) {
  const pass = {};
  vtkRenderPass.extend(pass, {});
  pass.getShaderReplacement = () => null;
  pass.traverse = (view, rendererNode) => {
    const gl = view.getContext();
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(
      gl.SRC_ALPHA,
      gl.ONE_MINUS_SRC_ALPHA,
      gl.ONE,
      gl.ONE_MINUS_SRC_ALPHA
    );
    gl.depthMask(false);
    pass.setCurrentOperation('translucentPass');
    rendererNode.traverse(pass);
    gl.depthMask(true);
  };
  scene.view.setRenderPasses([
    vtkForwardPass.newInstance({ translucentPass: pass }),
  ]);
}

function makeScene(gc, coordinates = [0, 0, 0, 0, 0, 0]) {
  const poly = createPolyData(
    gc,
    coordinates,
    [255, 0, 0, 255, 0, 0, 255, 255]
  );
  for (const [name, components, values] of [
    ['scale', 3, [0.6, 0.25, 0.3, 0.4, 0.7, 0.2]],
    ['rotation', 4, [0.92388, 0, 0, 0.38268, 1, 0, 0, 0]],
    ['opacity', 1, [0.6, 0.4]],
  ]) {
    poly.getPointData().addArray(
      vtkDataArray.newInstance({
        name,
        numberOfComponents: components,
        values: Float32Array.from(values),
      })
    );
  }
  const scene = createScene(
    gc,
    vtkPointGaussianMapper.newInstance({
      emissive: false,
      anisotropic: true,
      scaleArray: 'scale',
      rotationArray: 'rotation',
      opacityArray: 'opacity',
    }),
    poly,
    60
  );
  lookDownZ(scene.renderer, 1.5);
  useAlphaPass(scene);
  return scene;
}

function orderArray(values) {
  return vtkDataArray.newInstance({ values: Uint32Array.from(values) });
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'vtkPointGaussianMapper preserves high input ids across selection modes and actor order',
  async ({ skip }) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const highId = 0x1000000;
      const poly = createPolyData(gc, [0, 0, 0]);
      const order = gc.registerResource(orderArray([0]));
      const mapper = vtkPointGaussianMapper.newInstance({
        emissive: false,
        scaleFactor: 0.15,
        splatShaderCode: DISC,
        coordinateShiftAndScaleEnabled: false,
        pointOrder: order,
      });
      const scene = createScene(gc, mapper, poly, 60);
      scene.actor.getProperty().setPointSize(6);
      lookDownZ(scene.renderer, 1.5);

      const otherPoly = createPolyData(gc, [1, 0, 0]);
      otherPoly.getVerts().setData(Uint32Array.of(1, 0));
      const otherMapper = gc.registerResource(vtkMapper.newInstance());
      otherMapper.setInputData(otherPoly);
      const otherActor = gc.registerResource(vtkActor.newInstance());
      otherActor.setMapper(otherMapper);
      scene.renderer.addActor(otherActor);
      const selector = createPointSelector(scene);
      const gl = scene.view.getContext();
      if (gl.getParameter(gl.MAX_TEXTURE_SIZE) ** 2 <= highId) skip();
      poly.getPoints().setData(new Float32Array((highId + 1) * 3), 3);
      order.setData(Uint32Array.of(highId));
      const selectCenter = async () =>
        attributeIds(
          await selector.selectAsync(scene.renderer, 30, 30, 30, 30)
        );

      for (const gaussianLast of [false, true]) {
        if (gaussianLast) {
          scene.renderer.removeActor(scene.actor);
          scene.renderer.addActor(scene.actor);
        }
        for (const fieldAssociation of [
          FieldAssociations.FIELD_ASSOCIATION_POINTS,
          FieldAssociations.FIELD_ASSOCIATION_CELLS,
        ]) {
          selector.setFieldAssociation(fieldAssociation);
          expect(await selectCenter()).toEqual([highId]);
          order.setData(Uint32Array.of(0));
          expect(await selectCenter()).toEqual([0]);
          order.setData(Uint32Array.of(highId));
        }
      }

      mapper.setPointOrder(null);
      poly.getVerts().setData(Uint32Array.of(1, highId));
      selector.setFieldAssociation(FieldAssociations.FIELD_ASSOCIATION_POINTS);
      for (const scaleFactor of [0, 0.15]) {
        mapper.setScaleFactor(scaleFactor);
        expect(await selectCenter()).toEqual([highId]);
      }
      selector.setFieldAssociation(FieldAssociations.FIELD_ASSOCIATION_CELLS);
      expect(await selectCenter()).toEqual([0]);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'vtkPointGaussianMapper reorders splats without uploading their resident attributes',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const scene = makeScene(gc);
    const baseline = await capture(scene);
    const order = gc.registerResource(orderArray([0, 1]));
    scene.mapper.setPointOrder(order);
    const ordered = await capture(scene);
    expect(ordered.data).toEqual(baseline.data);

    const gl = scene.view.getContext();
    const buffers = vi.spyOn(gl, 'bufferData');
    const allocate = vi.spyOn(gl, 'texImage2D');
    const uploads = vi.spyOn(gl, 'texSubImage2D');
    const reads = vi.spyOn(WebGL2RenderingContext.prototype, 'getParameter');
    try {
      order.setData(Uint32Array.of(1, 0));
      const reversed = await capture(scene);
      expect(
        reads.mock.calls.flat(),
        'a read that waits for the GPU process'
      ).not.toContain(gl.UNPACK_ROW_LENGTH);
      const before = rgbaAt(ordered, 30, 30);
      const after = rgbaAt(reversed, 30, 30);
      expect(after[0], 'red splat now blends last').toBeGreaterThan(before[0]);
      expect(after[2], 'blue splat now blends first').toBeLessThan(before[2]);
      expect(buffers.mock.calls).toHaveLength(0);
      expect(allocate.mock.calls).toHaveLength(0);
      expect(uploads.mock.calls).toHaveLength(1);
      expect(uploads.mock.calls[0].at(-1)).toEqual(Uint32Array.of(1, 0));

      uploads.mockClear();
      order.getData().reverse();
      order.modified();
      expect((await capture(scene)).data).toEqual(ordered.data);
      expect(uploads.mock.calls).toHaveLength(1);
      expect(uploads.mock.calls[0].at(-1)).toBeInstanceOf(Uint32Array);

      uploads.mockClear();
      const colors = scene.polyData.getPointData().getScalars();
      colors.getData()[0] = 0;
      colors.getData()[1] = 255;
      colors.modified();
      expect(rgbaAt(await capture(scene), 30, 30)[1]).toBeGreaterThan(0);
      expect(uploads.mock.calls).toHaveLength(1);
      expect(uploads.mock.calls[0].at(-1)).toBeInstanceOf(Uint8Array);
    } finally {
      buffers.mockRestore();
      allocate.mockRestore();
      uploads.mockRestore();
      reads.mockRestore();
      gc.releaseResources();
    }
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'vtkPointGaussianMapper reuses the order texture for a longer and a shorter subset',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const columns = [10, 20, 30, 40, 50];
    const order = gc.registerResource(orderArray([0, 1, 2]));
    const scene = createScene(
      gc,
      vtkPointGaussianMapper.newInstance({
        emissive: false,
        scaleFactor: 0.1,
        splatShaderCode: DISC,
        pointOrder: order,
      }),
      createPolyData(
        gc,
        columns.flatMap((column) => [column / 20 - 1.5, 0, 0])
      ),
      60
    );
    lookDownZ(scene.renderer, 1.5);
    const drawn = async () => {
      const image = await capture(scene);
      return columns.filter((column) => countLitAlong(image, { column }) > 0);
    };
    expect(await drawn()).toEqual([10, 20, 30]);

    const gl = scene.view.getContext();
    const allocate = vi.spyOn(gl, 'texImage2D');
    try {
      order.setData(Uint32Array.of(1, 2, 3, 4));
      expect(await drawn()).toEqual([20, 30, 40, 50]);
      order.setData(Uint32Array.of(0, 2, 4));
      expect(await drawn()).toEqual([10, 30, 50]);
      expect(allocate.mock.calls).toHaveLength(0);
    } finally {
      allocate.mockRestore();
      gc.releaseResources();
    }
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'vtkPointGaussianMapper keeps its shaders when only the order changes',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const scene = makeScene(gc);
    const { mapper, renderWindow, view } = scene;
    const order = gc.registerResource(orderArray([0, 1]));
    mapper.setPointOrder(order);
    // Read whenever the shaders are built
    let builds = 0;
    mapper.getViewSpecificProperties().OpenGL = {
      get ShaderReplacements() {
        builds += 1;
        return [];
      },
    };
    const ordered = await capture(scene);
    expect(builds).toBeGreaterThan(0);

    builds = 0;
    order.setData(Uint32Array.of(1, 0));
    const reversed = await capture(scene);
    expect(reversed.data).not.toEqual(ordered.data);
    expect(builds, 'after an edit of the order').toBe(0);
    mapper.setPointOrder(gc.registerResource(orderArray([0, 1])));
    expect((await capture(scene)).data).toEqual(ordered.data);
    expect(builds, 'after another order').toBe(0);

    mapper.setSplatShaderCode(DISC);
    renderWindow.render();
    expect(builds).toBeGreaterThan(0);

    const bank = createPointTextureBank(view);
    [
      ['pointPositions', 3, [0, 0, 0, 0, 0, 0]],
      ['pointColors', 4, [1, 0, 0, 1, 0, 0, 1, 1]],
      ['pointRadius', 3, [0.6, 0.25, 0.3, 0.4, 0.7, 0.2]],
      ['pointRotation', 4, [1, 0, 0, 0, 1, 0, 0, 0]],
    ].forEach(([name, components, values]) =>
      bank.write(name, Float32Array.from(values), components, 2, 0, 2)
    );
    bank.write('pointOrder', Uint32Array.of(0, 1), 1, 2, 0, 2);
    const drawPrepared = () => {
      mapper.setPreparedPointTextures({
        window: view,
        context: view.getContext(),
        generation: view.getGraphicsResourceGeneration(),
        maximumId: 1,
        bind: bank.bind,
        unbind: bank.unbind,
      });
      renderWindow.render();
    };
    drawPrepared();
    builds = 0;
    drawPrepared();
    expect(builds, 'after other prepared textures').toBe(0);
    bank.release();
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'vtkPointGaussianMapper ordered textures preserve shifted positions across texture rows',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const scene = createScene(
      gc,
      vtkPointGaussianMapper.newInstance({
        emissive: false,
        scaleFactor: 0.1,
      }),
      createPolyData(gc, [0, 0, 0]),
      60
    );
    scene.renderWindow.render();
    const width = scene.view
      .getContext()
      .getParameter(scene.view.getContext().MAX_TEXTURE_SIZE);
    const coordinates = new Float64Array((width + 1) * 3);
    for (let i = 0; i <= width; i++) coordinates[3 * i] = 1e8 - 10;
    coordinates[width * 3] = 1e8 + 1;
    scene.polyData.getPoints().setData(coordinates, 3);
    const camera = lookDownZ(scene.renderer, 1.5);
    camera.setPosition(1e8, 0, 10);
    camera.setFocalPoint(1e8, 0, 0);
    const order = gc.registerResource(orderArray([width]));
    scene.mapper.setPointOrder(order);
    expect(rgbaAt(await capture(scene), 50, 30)[0]).toBeGreaterThan(0);
    const selector = createPointSelector(scene);
    expect(
      attributeIds(await selector.selectAsync(scene.renderer, 50, 30, 50, 30))
    ).toEqual([width]);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'vtkPointGaussianMapper neither draws nor picks an invalid or an empty order',
  async () => {
    allowLogs('error', /pointOrder requires/);
    const gc = testUtils.createGarbageCollector();
    const scene = makeScene(gc);
    const order = gc.registerResource(orderArray([2]));
    scene.mapper.setPointOrder(order);
    const selector = createPointSelector(scene);
    expect(await selector.selectAsync(scene.renderer, 30, 30, 30, 30)).toEqual(
      []
    );
    expect(rgbaAt(await capture(scene), 30, 30).slice(0, 3)).toEqual([0, 0, 0]);
    order.setData(Uint32Array.of(1));
    expect(rgbaAt(await capture(scene), 30, 30)[2]).toBeGreaterThan(0);
    order.setData(new Uint32Array());
    expect(rgbaAt(await capture(scene), 30, 30).slice(0, 3)).toEqual([0, 0, 0]);
    order.setData(Uint32Array.of(0));
    expect(rgbaAt(await capture(scene), 30, 30)[0]).toBeGreaterThan(0);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'vtkPointGaussianMapper ordered subsets retain input point ids for selection',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const scene = makeScene(gc, [-1, 0, 0, 1, 0, 0]);
    const order = gc.registerResource(orderArray([1]));
    scene.mapper.setPointOrder(order);
    const selector = createPointSelector(scene);
    expect(
      attributeIds(await selector.selectAsync(scene.renderer, 50, 30, 50, 30))
    ).toEqual([1]);
    expect(await selector.selectAsync(scene.renderer, 10, 30, 10, 30)).toEqual(
      []
    );
    order.setData(Uint32Array.of(0));
    expect(
      attributeIds(await selector.selectAsync(scene.renderer, 10, 30, 10, 30))
    ).toEqual([0]);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'vtkPointGaussianMapper releases ordered textures and redraws after release or mode changes',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const tracker = testUtils.trackWebGLObjects();
    const scene = makeScene(gc);
    scene.renderWindow.render();
    const ordinaryObjects = tracker.count();
    const order = gc.registerResource(orderArray([0, 1]));
    scene.mapper.setPointOrder(order);
    const before = await capture(scene);
    const orderedObjects = tracker.count();
    scene.view
      .getViewNodeFor(scene.mapper)
      .releaseGraphicsResources(scene.view);
    expect(tracker.count()).toBeLessThan(orderedObjects);
    expect((await capture(scene)).data).toEqual(before.data);

    scene.mapper.setScaleFactor(0);
    scene.renderWindow.render();
    scene.mapper.setScaleFactor(1);
    expect((await capture(scene)).data).toEqual(before.data);
    scene.mapper.setPointOrder(null);
    scene.renderWindow.render();
    expect(tracker.count()).toBe(ordinaryObjects);
    expect((await capture(scene)).data).toEqual(before.data);
    gc.releaseResources();
  }
);

// A red splat at the origin, drawn from the mapper's own textures, and a bank
// that holds a blue one. Farther points of the input are not drawn.
function makePreparedScene(gc, fartherPoints = []) {
  const count = 1 + fartherPoints.length / 3;
  const scene = createScene(
    gc,
    vtkPointGaussianMapper.newInstance({
      emissive: false,
      anisotropic: true,
      scaleFactor: 0.15,
      splatShaderCode: DISC,
      pointOrder: gc.registerResource(orderArray([0])),
    }),
    createPolyData(
      gc,
      [0, 0, 0, ...fartherPoints],
      Array.from({ length: count }, () => [255, 0, 0]).flat()
    ),
    60
  );
  lookDownZ(scene.renderer, 1.5);
  scene.renderWindow.render();

  const { view } = scene;
  const bank = createPointTextureBank(view);
  [
    ['pointPositions', 3, [0, 0, 0]],
    ['pointColors', 4, [0, 0, 1, 1]],
    ['pointRadius', 3, [1, 1, 1]],
    ['pointRotation', 4, [1, 0, 0, 0]],
  ].forEach(([name, components, values]) =>
    bank.write(name, Float32Array.from(values), components, 1, 0, 1)
  );
  bank.write('pointOrder', Uint32Array.of(0), 1, 1, 0, 1);
  const prepared = {
    window: view,
    context: view.getContext(),
    generation: view.getGraphicsResourceGeneration(),
    maximumId: 0,
    bind: bank.bind,
    unbind: bank.unbind,
  };
  const centre = async () => rgbaAt(await capture(scene), 30, 30).slice(0, 3);
  return { ...scene, bank, prepared, centre };
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'vtkPointGaussianMapper draws its input again once prepared textures are removed',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { mapper, polyData, bank, prepared, centre } = makePreparedScene(gc);
    expect(await centre()).toEqual([255, 0, 0]);
    mapper.setPreparedPointTextures(prepared);
    expect(await centre()).toEqual([0, 0, 255]);

    polyData
      .getPointData()
      .getScalars()
      .setData(Uint8Array.of(0, 255, 0), 3);
    expect(await centre(), 'prepared textures hide the input').toEqual([
      0, 0, 255,
    ]);
    mapper.setPreparedPointTextures(null);
    bank.release();
    expect(await centre()).toEqual([0, 255, 0]);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'vtkPointGaussianMapper draws prepared textures without the colours of its input',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { mapper, bank, prepared, centre } = makePreparedScene(gc);
    mapper.setPreparedPointTextures(prepared);
    mapper.setDirectColorArray('missing');
    expect(await centre()).toEqual([0, 0, 255]);

    mapper.setPreparedPointTextures(null);
    mapper.setDirectColorArray(null);
    bank.release();
    expect(await centre()).toEqual([255, 0, 0]);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'vtkPointGaussianMapper draws prepared textures in place after an input that spans a large range',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { mapper, bank, prepared, centre } = makePreparedScene(
      gc,
      [1000, 0, 0]
    );
    const order = mapper.getPointOrder();
    expect(await centre()).toEqual([255, 0, 0]);
    mapper.setPreparedPointTextures(prepared);
    expect(await centre(), 'after ordered splats').toEqual([0, 0, 255]);

    mapper.setPreparedPointTextures(null);
    mapper.setPointOrder(null);
    expect(await centre()).toEqual([255, 0, 0]);
    mapper.setPointOrder(order);
    mapper.setPreparedPointTextures(prepared);
    expect(await centre(), 'after unordered splats').toEqual([0, 0, 255]);
    bank.release();
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'vtkPointGaussianMapper frees its own textures while it draws prepared ones',
  () => {
    const gc = testUtils.createGarbageCollector();
    const tracker = testUtils.trackWebGLObjects();
    const { mapper, renderWindow, bank, prepared } = makePreparedScene(gc);
    const withBoth = tracker.count();
    mapper.setPreparedPointTextures(prepared);
    renderWindow.render();
    expect(tracker.count(), 'positions, colours and order').toBe(withBoth - 3);
    mapper.setPreparedPointTextures(null);
    renderWindow.render();
    expect(tracker.count()).toBe(withBoth);
    bank.release();
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'point texture uploads keep their values when a host premultiplies its images',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const scene = makePreparedScene(gc);
    const { mapper, bank, prepared, view } = scene;
    mapper.setPreparedPointTextures(prepared);
    // Long along z, then turned to stand upright in the view.
    const write = () =>
      [
        ['pointRadius', [1, 1, 5]],
        ['pointRotation', [Math.SQRT1_2, Math.SQRT1_2, 0, 0]],
      ].forEach(([name, values]) =>
        bank.write(name, Float32Array.from(values), values.length, 1, 0, 1)
      );
    write();
    const expected = await capture(scene);
    expect(countLitAlong(expected, { column: 30 })).toBeGreaterThan(
      2 * countLitAlong(expected, { row: 30 })
    );

    const gl = view.getContext();
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    write();
    expect(gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL)).toBe(true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    expect((await capture(scene)).data).toEqual(expected.data);
    bank.release();
    gc.releaseResources();
  }
);
