import { describe, it, expect } from 'vitest';
import testUtils, {
  countDifferingPixels,
} from 'vtk.js/Sources/Testing/testUtils';
import { createTrackedRenderView } from 'vtk.js/Sources/Testing/renderTestUtils';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkTexture from 'vtk.js/Sources/Rendering/Core/Texture';

const SIZE = 512;
// The part of the picture that is read, in the middle of the texture
const PATCH = 40;

// Draws the texture about five times smaller than it is and returns the red
// values from the middle of the picture.
function createSmallSquare(gc, texture) {
  const { renderer, renderWindow, view } = createTrackedRenderView(gc);
  const plane = gc.registerResource(vtkPlaneSource.newInstance());
  const square = plane.getOutputData();
  if (texture.getCubeMap()) {
    // The square shows the +Z face
    square.getPointData().setTCoords(
      vtkDataArray.newInstance({
        numberOfComponents: 3,
        values: square
          .getPoints()
          .getData()
          .map((value, i) => (i % 3 === 2 ? 1 : 2 * value)),
      })
    );
  }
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
  camera.setParallelScale(2);

  return () => {
    renderWindow.render();
    const gl = view.getContext();
    const picture = new ImageData(PATCH, PATCH);
    gl.readPixels(
      ...view.getSize().map((length) => (length - PATCH) / 2),
      PATCH,
      PATCH,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array(picture.data.buffer)
    );
    return picture;
  };
}

const redRange = ({ data }) => {
  const reds = data.filter((_, i) => i % 4 === 0);
  return [Math.min(...reds), Math.max(...reds)];
};

function expectGray(picture) {
  const [min, max] = redRange(picture);
  expect(min).toBeGreaterThan(110);
  expect(max).toBeLessThan(145);
}

function expectBlackAndWhite(picture) {
  const [min, max] = redRange(picture);
  expect(min).toBeLessThan(60);
  expect(max).toBeGreaterThan(195);
}

// Single black and white texels, which the mip levels average to gray
function createTexels(TypedArray, components, white, width, height) {
  const texels = new TypedArray(width * height * components);
  for (let i = 0; i < width * height; i++) {
    const value = (i + Math.floor(i / width)) % 2 ? white : 0;
    texels.fill(value, i * components, (i + 1) * components);
    if (components === 4) {
      texels[4 * i + 3] = white;
    }
  }
  return texels;
}

const createImageSource = () =>
  new ImageData(createTexels(Uint8ClampedArray, 4, 255, SIZE, SIZE), SIZE);

function createCanvas() {
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  canvas.getContext('2d').putImageData(createImageSource(), 0, 0);
  return canvas;
}

function createInput(gc, components, { width = SIZE, height = SIZE } = {}) {
  const image = gc.registerResource(vtkImageData.newInstance());
  image.setDimensions(width, height, 1);
  image.getPointData().setScalars(
    vtkDataArray.newInstance({
      numberOfComponents: components,
      values: createTexels(Uint8Array, components, 255, width, height),
    })
  );
  return image;
}

const SOURCES = {
  'image data': (texture) => texture.setJsImageData(createImageSource()),
  'a canvas': (texture) => texture.setCanvas(createCanvas()),
  'an image': async (texture) => {
    const image = new Image();
    image.src = createCanvas().toDataURL();
    await image.decode();
    texture.setImage(image);
  },
  'an image bitmap': async (texture) =>
    texture.setImageBitmap(await createImageBitmap(createImageSource())),
  'RGBA input': (texture, gc) => texture.setInputData(createInput(gc, 4)),
  'RGB input': (texture, gc) =>
    texture.setInputData(createInput(gc, 3, { width: 530, height: 330 })),
  'gray input': (texture, gc) => texture.setInputData(createInput(gc, 1)),
  'a cube map': (texture, gc) => {
    texture.setCubeMap(true);
    const face = createInput(gc, 3);
    [0, 1, 2, 3, 4, 5].forEach((port) => texture.setInputData(face, port));
  },
};

describe.skipIf(__VTK_TEST_NO_WEBGL__)('the mip levels of a texture', () => {
  it.each([
    ...Object.keys(SOURCES).map((source) => [source, false]),
    ['RGB input', true],
  ])(
    'are drawn for %s only while mipmap is on (resizable: %s)',
    async (source, resizable) => {
      const gc = testUtils.createGarbageCollector();
      const texture = gc.registerResource(
        vtkTexture.newInstance({ interpolate: true, resizable })
      );
      await SOURCES[source](texture, gc);
      const draw = createSmallSquare(gc, texture);
      const withoutMipmap = draw();
      expectBlackAndWhite(withoutMipmap);

      texture.setMipmap(true);
      expectGray(draw());

      texture.setMipmap(false);
      expect(countDifferingPixels(draw(), withoutMipmap)).toBe(0);
      gc.releaseResources();
    }
  );

  it.each(['RGB input', 'a cube map'])(
    'follow the sampler of %s, whether mipmap is on or off',
    async (source) => {
      const gc = testUtils.createGarbageCollector();
      const texture = gc.registerResource(vtkTexture.newInstance());
      await SOURCES[source](texture, gc);
      const draw = createSmallSquare(gc, texture);
      const sampler = {
        magFilter: 'linear',
        minFilter: 'linear',
        wrapS: 'clamp-to-edge',
        wrapT: 'clamp-to-edge',
      };
      [false, true].forEach((mipmap) => {
        texture.set({ interpolate: mipmap, mipmap });
        texture.setSampler(sampler);
        expectBlackAndWhite(draw());
        texture.setSampler({ ...sampler, minFilter: 'linear-mipmap-linear' });
        expectGray(draw());
      });

      texture.setSampler(null);
      expectGray(draw());
      gc.releaseResources();
    }
  );

  it('follow the texels of the image', () => {
    const gc = testUtils.createGarbageCollector();
    const texture = gc.registerResource(
      vtkTexture.newInstance({ interpolate: true, mipmap: true })
    );
    const input = createInput(gc, 4);
    texture.setInputData(input);
    const draw = createSmallSquare(gc, texture);
    expectGray(draw());

    input.getPointData().getScalars().getData().fill(255);
    texture.modified();
    expect(redRange(draw())).toEqual([255, 255]);
    gc.releaseResources();
  });

  it('leave the picture in place while a new image loads', async () => {
    const gc = testUtils.createGarbageCollector();
    const texture = gc.registerResource(
      vtkTexture.newInstance({ interpolate: true })
    );
    await SOURCES['an image'](texture);
    const draw = createSmallSquare(gc, texture);
    const before = draw();

    // This one can finish only after the test has drawn
    const next = new Image();
    next.src = document.createElement('canvas').toDataURL();
    expect(next.complete).toBe(false);
    texture.setImage(next);
    const loaded = new Promise((resolve) => {
      next.addEventListener('load', resolve);
    });
    texture.setMipmap(true);
    expect(countDifferingPixels(draw(), before)).toBe(0);
    await loaded;
    gc.releaseResources();
  });

  it('are drawn for a resizable image without the setting', async () => {
    const gc = testUtils.createGarbageCollector();
    const texture = gc.registerResource(
      vtkTexture.newInstance({ interpolate: true, resizable: true })
    );
    await SOURCES['image data'](texture, gc);
    expectGray(createSmallSquare(gc, texture)());
    gc.releaseResources();
  });

  it.each([
    [
      'the texture does not interpolate',
      (texture, gc) => {
        texture.setInterpolate(false);
        texture.setInputData(createInput(gc, 4));
      },
    ],
    [
      'the input data has floats',
      (texture, gc) => {
        const input = createInput(gc, 4);
        const values = createTexels(Float32Array, 4, 1, SIZE, SIZE);
        input
          .getPointData()
          .setScalars(
            vtkDataArray.newInstance({ numberOfComponents: 4, values })
          );
        texture.setInputData(input);
      },
    ],
  ])('are not drawn when %s', (_, setup) => {
    const gc = testUtils.createGarbageCollector();
    const texture = gc.registerResource(
      vtkTexture.newInstance({ interpolate: true })
    );
    setup(texture, gc);
    const draw = createSmallSquare(gc, texture);
    const withoutMipmap = draw();
    texture.setMipmap(true);
    expect(countDifferingPixels(draw(), withoutMipmap)).toBe(0);
    expectBlackAndWhite(withoutMipmap);
    gc.releaseResources();
  });
});
