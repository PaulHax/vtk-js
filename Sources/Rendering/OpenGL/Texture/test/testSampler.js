import { it, expect } from 'vitest';
import testUtils, {
  centerPixel,
  countDifferingPixels,
} from 'vtk.js/Sources/Testing/testUtils';
import { createTrackedRenderView } from 'vtk.js/Sources/Testing/renderTestUtils';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkTexture from 'vtk.js/Sources/Rendering/Core/Texture';

// Draws the texture on a square that fills the view, from -0.5 to 1.5 in both
// texture coordinates: the picture shows the wrap modes, and each texel of a
// texture with more than 100 of them in a row is smaller than a pixel.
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

// Single black and white texels, which a mip level averages to gray
const SIZE = 512;
function createPattern(components, white) {
  const values = Array.from({ length: SIZE * SIZE }, (_, i) =>
    (i + Math.floor(i / SIZE)) % 2 ? white : 0
  );
  return values.flatMap((value) =>
    components === 4
      ? [value, value, value, white]
      : new Array(components).fill(value)
  );
}

function createImageData(gc, numberOfComponents, values) {
  const image = gc.registerResource(vtkImageData.newInstance());
  image.setDimensions(SIZE, SIZE, 1);
  image
    .getPointData()
    .setScalars(vtkDataArray.newInstance({ numberOfComponents, values }));
  return image;
}

const SOURCES = {
  'an image': (texture) =>
    texture.setJsImageData(
      new ImageData(new Uint8ClampedArray(createPattern(4, 255)), SIZE, SIZE)
    ),
  'RGB data': (texture, gc) =>
    texture.setInputData(
      createImageData(gc, 3, new Uint8Array(createPattern(3, 255)))
    ),
  'float data': (texture, gc) =>
    texture.setInputData(
      createImageData(gc, 4, new Float32Array(createPattern(4, 1)))
    ),
};

it.skipIf(__VTK_TEST_NO_WEBGL__).each([
  ['an image', false],
  ['an image', true],
  ['RGB data', false],
  ['RGB data', true],
])(
  'draws the mip levels of %s for a mipmap filter (resizable: %s)',
  (source, resizable) => {
    const gc = testUtils.createGarbageCollector();
    const texture = gc.registerResource(
      vtkTexture.newInstance({ resizable, interpolate: true })
    );
    SOURCES[source](texture, gc);
    const draw = createTexturedSquare(gc, texture);
    const withoutSampler = draw();

    const sampler = {
      magFilter: 'nearest',
      minFilter: 'nearest',
      wrapS: 'repeat',
      wrapT: 'repeat',
    };
    texture.setSampler(sampler);
    expect([0, 255]).toContain(centerPixel(draw())[0]);

    texture.setSampler({ ...sampler, minFilter: 'nearest-mipmap-nearest' });
    const [red] = centerPixel(draw());
    expect(red).toBeGreaterThan(100);
    expect(red).toBeLessThan(155);

    texture.setSampler(null);
    expect(countDifferingPixels(draw(), withoutSampler)).toBe(0);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'draws data that has no mip levels with the base filter of its sampler',
  () => {
    const gc = testUtils.createGarbageCollector();
    const texture = gc.registerResource(
      vtkTexture.newInstance({ resizable: true })
    );
    SOURCES['float data'](texture, gc);
    texture.setSampler({
      magFilter: 'nearest',
      minFilter: 'nearest-mipmap-nearest',
      wrapS: 'repeat',
      wrapT: 'repeat',
    });
    const { data } = createTexturedSquare(gc, texture)();
    const reds = new Set(data.filter((_, i) => i % 4 === 0));
    expect(reds.has(0) && reds.has(255)).toBe(true);
    gc.releaseResources();
  }
);
