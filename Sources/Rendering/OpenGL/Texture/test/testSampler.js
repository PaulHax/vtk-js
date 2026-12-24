import { it, expect } from 'vitest';
import testUtils, {
  countDifferingPixels,
} from 'vtk.js/Sources/Testing/testUtils';
import { createTrackedRenderView } from 'vtk.js/Sources/Testing/renderTestUtils';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkTexture from 'vtk.js/Sources/Rendering/Core/Texture';

// Draws the texture on a square that fills the view, from -0.5 to 1.5 in both
// texture coordinates, so that the picture shows the wrap modes.
function createTexturedSquare(gc, texture) {
  const { renderer, renderWindow, view } = createTrackedRenderView(gc);
  const plane = gc.registerResource(vtkPlaneSource.newInstance());
  const square = plane.getOutputData();
  const tcoords = square.getPointData().getTCoords();
  tcoords.setData(tcoords.getData().map((value) => value * 2 - 0.5));

  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputData(square);
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  actor.addTexture(texture);
  renderer.addActor(actor);
  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  renderer.resetCamera();
  camera.setParallelScale(0.5);

  return () => {
    renderWindow.render();
    const gl = view.getContext();
    const [width, height] = view.getSize();
    const picture = new ImageData(width, height);
    const pixels = new Uint8Array(picture.data.buffer);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return picture;
  };
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'clamps a texture again after its sampler or its repeat flag is removed',
  () => {
    const gc = testUtils.createGarbageCollector();
    const texture = gc.registerResource(vtkTexture.newInstance());
    const colors = [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255];
    texture.setJsImageData(
      new ImageData(new Uint8ClampedArray([...colors, 255, 255, 0, 255]), 2, 2)
    );
    const draw = createTexturedSquare(gc, texture);
    const clamped = draw();
    const changedPixels = () => countDifferingPixels(draw(), clamped);

    texture.setSampler({
      magFilter: 'nearest',
      minFilter: 'nearest',
      wrapS: 'repeat',
      wrapT: 'mirrored-repeat',
    });
    expect(changedPixels()).toBeGreaterThan(0);
    texture.setSampler(null);
    expect(changedPixels()).toBe(0);

    texture.setRepeat(true);
    expect(changedPixels()).toBeGreaterThan(0);
    texture.setRepeat(false);
    expect(changedPixels()).toBe(0);
    gc.releaseResources();
  }
);
