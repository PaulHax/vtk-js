import { it, expect, onTestFinished, vi } from 'vitest';
import testUtils, {
  countDifferingPixels,
} from 'vtk.js/Sources/Testing/testUtils';
import {
  createConeActor,
  createTrackedRenderView,
} from 'vtk.js/Sources/Testing/renderTestUtils';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkConeSource from 'vtk.js/Sources/Filters/Sources/ConeSource';
import vtkGlyph3DMapper from 'vtk.js/Sources/Rendering/Core/Glyph3DMapper';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';

// Glyphs far from the origin, which are drawn from shifted coordinates
function createGlyphActor(gc) {
  const points = gc.registerResource(vtkPolyData.newInstance());
  points
    .getPoints()
    .setData(Float64Array.from([1e6, 1e6, 0, 1e6 + 2, 1e6 + 1, 0]), 3);
  const cone = gc.registerResource(vtkConeSource.newInstance());
  const mapper = gc.registerResource(vtkGlyph3DMapper.newInstance());
  mapper.setInputData(points, 0);
  mapper.setInputConnection(cone.getOutputPort(), 1);
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  return actor;
}

function draw({ renderWindow, view }) {
  renderWindow.render();
  const gl = view.getContext();
  const [width, height] = view.getSize();
  const picture = new ImageData(width, height);
  const pixels = new Uint8Array(picture.data.buffer);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  return picture;
}

it.skipIf(__VTK_TEST_NO_WEBGL__).each([
  ['a mesh', createConeActor],
  ['glyphs', createGlyphActor],
])(
  'shows %s prepared while hidden without another upload',
  (_, createActor) => {
    const gc = testUtils.createGarbageCollector();
    const bufferData = vi.spyOn(WebGL2RenderingContext.prototype, 'bufferData');
    onTestFinished(() => bufferData.mockRestore());

    const reference = createTrackedRenderView(gc);
    reference.renderer.addActor(createActor(gc));
    reference.renderer.resetCamera();
    bufferData.mockClear();
    const picture = draw(reference);
    const uploads = bufferData.mock.calls.length;
    expect(uploads).toBeGreaterThan(0);

    const scene = createTrackedRenderView(gc);
    const actor = createActor(gc);
    scene.renderer.addActor(actor);
    scene.renderer.resetCamera();
    actor.setVisibility(false);
    scene.renderWindow.render();
    bufferData.mockClear();
    scene.view.preparePolygonalGeometry(scene.renderer, actor);
    expect(bufferData).toHaveBeenCalledTimes(uploads);

    actor.setVisibility(true);
    expect(countDifferingPixels(draw(scene), picture)).toBe(0);
    expect(bufferData).toHaveBeenCalledTimes(uploads);
    gc.releaseResources();
  }
);
