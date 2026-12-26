import { afterEach, it, expect, vi } from 'vitest';
import testUtils, {
  countDifferingPixels,
} from 'vtk.js/Sources/Testing/testUtils';
import {
  createConeActor,
  createTrackedRenderView,
} from 'vtk.js/Sources/Testing/renderTestUtils';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkImageMapper from 'vtk.js/Sources/Rendering/Core/ImageMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkTexture from 'vtk.js/Sources/Rendering/Core/Texture';
import vtkVolume from 'vtk.js/Sources/Rendering/Core/Volume';
import vtkVolumeMapper from 'vtk.js/Sources/Rendering/Core/VolumeMapper';

const PIXELS = [
  255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255,
];

function createImage(gc) {
  const image = gc.registerResource(vtkImageData.newInstance());
  image.setDimensions(4, 4, 4);
  image.getPointData().setScalars(
    vtkDataArray.newInstance({
      values: Uint8Array.from({ length: 64 }, (_, i) => i * 4),
    })
  );
  return image;
}

function createImageProp(gc, propClass, mapperClass) {
  const mapper = gc.registerResource(mapperClass.newInstance());
  mapper.setInputData(createImage(gc));
  const prop = gc.registerResource(propClass.newInstance());
  prop.setMapper(mapper);
  return prop;
}

const PROPS = {
  'a textured mesh': (gc) => {
    const plane = gc.registerResource(vtkPlaneSource.newInstance());
    const mapper = gc.registerResource(vtkMapper.newInstance());
    mapper.setInputConnection(plane.getOutputPort());
    const texture = gc.registerResource(vtkTexture.newInstance());
    texture.setJsImageData(new ImageData(new Uint8ClampedArray(PIXELS), 2, 2));
    const actor = gc.registerResource(vtkActor.newInstance());
    actor.setMapper(mapper);
    actor.addTexture(texture);
    return actor;
  },
  'a mesh without its front faces': (gc) => {
    const actor = createConeActor(gc);
    actor.getProperty().setFrontfaceCulling(true);
    return actor;
  },
  'a slice': (gc) => createImageProp(gc, vtkImageSlice, vtkImageMapper),
  'a volume': (gc) => createImageProp(gc, vtkVolume, vtkVolumeMapper),
};

function readPicture(view) {
  const gl = view.getContext();
  const [width, height] = view.getSize();
  const picture = new ImageData(width, height);
  const pixels = new Uint8Array(picture.data.buffer);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  return picture;
}

async function loseAndRestoreContext(view) {
  // An event has to be over before the context can change again
  const event = (name) =>
    new Promise((resolve) => {
      view
        .getCanvas()
        .addEventListener(name, () => setTimeout(resolve), { once: true });
    });
  const extension = view.getContext().getExtension('WEBGL_lose_context');
  const lost = event('webglcontextlost');
  extension.loseContext();
  await lost;
  const restored = event('webglcontextrestored');
  extension.restoreContext();
  await restored;
}

afterEach(() => vi.restoreAllMocks());

it.skipIf(__VTK_TEST_NO_WEBGL__).each(Object.keys(PROPS))(
  'draws %s as before after a lost context is restored',
  async (name) => {
    // A volume makes new noise for its rays in each context, and other noise can
    // round a pixel to another color
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const gc = testUtils.createGarbageCollector();
    const { renderer, renderWindow, view } = createTrackedRenderView(gc);
    renderWindow.render();
    const empty = readPicture(view);
    renderer.addViewProp(PROPS[name](gc));
    renderer.resetCamera();
    renderWindow.render();
    const picture = readPicture(view);
    expect(countDifferingPixels(picture, empty)).toBeGreaterThan(1000);

    await loseAndRestoreContext(view);
    renderWindow.render();
    expect(countDifferingPixels(readPicture(view), picture)).toBe(0);
    gc.releaseResources();
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'picks outside of the canvas after a lost context is restored',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, renderWindow, view } = createTrackedRenderView(gc);
    renderer.addActor(createConeActor(gc));
    renderer.resetCamera();
    renderWindow.render();
    const picture = readPicture(view);
    const [width, height] = view.getSize();
    const selector = gc.registerResource(view.createSelector());
    selector.attach(view, renderer);
    selector.setArea(0, 0, width - 1, height - 1);
    const pick = () => {
      selector.captureBuffers();
      return selector.generateSelection(0, 0, width - 1, height - 1).length;
    };
    expect(pick()).toBe(1);

    await loseAndRestoreContext(view);
    renderWindow.render();
    expect(pick()).toBe(1);
    expect(countDifferingPixels(readPicture(view), picture)).toBe(0);
    gc.releaseResources();
  }
);
