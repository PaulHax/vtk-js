import { it, expect } from 'vitest';
import { allowLogs } from 'vtk.js/Sources/Testing/logging';
import testUtils, {
  countDifferingPixels,
} from 'vtk.js/Sources/Testing/testUtils';

import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPointGaussianMapper from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper';
import vtkPointSpriteMapper from 'vtk.js/Sources/Rendering/Core/PointSpriteMapper';
import {
  capture,
  createPolyData,
  createScene,
  lookDownZ,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';

const BROKEN = 'this does not compile';

// Two triangles in opposite corners of the view. A draw that borrows their
// buffers for a triangle strip covers the middle too.
function addMesh(gc, renderer) {
  const mesh = createPolyData(
    gc,
    [-1, -1, 0, -0.5, -1, 0, -1, -0.5, 0, 1, 1, 0, 0.5, 1, 0, 1, 0.5, 0]
  );
  mesh.getPolys().setData(Uint16Array.of(3, 0, 1, 2, 3, 3, 4, 5));
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputData(mesh);
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  actor.getProperty().setColor(0.4, 0.4, 0.4);
  renderer.addActor(actor);
}

const breakReplacement = (mapper) => {
  mapper.getViewSpecificProperties().OpenGL = {
    ShaderReplacements: [
      {
        shaderType: 'Fragment',
        originalValue: '//VTK::Color::Impl',
        replaceFirst: true,
        replacementValue: BROKEN,
      },
    ],
  };
};
const breakSplatCode = (mapper) => mapper.setSplatShaderCode(BROKEN);

it.skipIf(__VTK_TEST_NO_WEBGL__).each([
  ['points', { scaleFactor: 0 }, breakReplacement],
  ['splats', {}, breakSplatCode],
  ['ordered splats', { pointOrder: [3, 2, 1, 0] }, breakSplatCode],
])(
  'a shader that does not build leaves the picture of other actors alone with %s',
  async (name, { pointOrder, ...values }, breakShader) => {
    for (const mapperClass of [vtkPointGaussianMapper, vtkPointSpriteMapper]) {
      const gc = testUtils.createGarbageCollector();
      const mapper = mapperClass.newInstance({
        scaleFactor: 0.2,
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
        createPolyData(gc, [0, 0, 0, 0.2, 0, 0, 0, 0.2, 0, 0.2, 0.2, 0]),
        60
      );
      lookDownZ(scene.renderer, 1.5);
      // The mesh draws first
      scene.renderer.removeActor(scene.actor);
      addMesh(gc, scene.renderer);
      const meshOnly = await capture(scene);

      scene.renderer.addActor(scene.actor);
      breakShader(mapper);
      // The error, the source of the shader and its log
      allowLogs('error', new RegExp(`${BROKEN}|^$`), 3);
      const failed = await capture(scene);
      expect(countDifferingPixels(failed, meshOnly)).toBe(0);
      const gl = scene.view.getContext();
      expect(gl.getError()).toBe(gl.NO_ERROR);

      mapper.setSplatShaderCode(null);
      mapper.getViewSpecificProperties().OpenGL = {};
      const drawn = await capture(scene);
      expect(countDifferingPixels(drawn, meshOnly)).toBeGreaterThan(0);
      gc.releaseResources();
    }
  }
);
