import { it, expect } from 'vitest';
import testUtils, {
  countDifferingPixels,
} from 'vtk.js/Sources/Testing/testUtils';
import { createTrackedRenderView } from 'vtk.js/Sources/Testing/renderTestUtils';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkSkybox from 'vtk.js/Sources/Rendering/Core/Skybox';
import vtkTexture from 'vtk.js/Sources/Rendering/Core/Texture';

const SIZE = 64;

// A face with a dark and a bright half
function createFace(gc) {
  const values = new Uint8Array(SIZE * SIZE * 3);
  values.fill(255, values.length / 2);
  const image = gc.registerResource(vtkImageData.newInstance());
  image.setDimensions(SIZE, SIZE, 1);
  image
    .getPointData()
    .setScalars(vtkDataArray.newInstance({ numberOfComponents: 3, values }));
  return image;
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'mip levels do not show at the edges of a magnified sky',
  () => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, renderWindow, view } = createTrackedRenderView(gc);
    const texture = gc.registerResource(
      vtkTexture.newInstance({ cubeMap: true, interpolate: true })
    );
    const face = createFace(gc);
    [0, 1, 2, 3, 4, 5].forEach((port) => texture.setInputData(face, port));
    const skybox = gc.registerResource(vtkSkybox.newInstance());
    skybox.setFormat('box');
    skybox.addTexture(texture);
    renderer.addActor(skybox);
    // An edge between two faces crosses the picture
    renderer.getActiveCamera().set({
      position: [0, 0, 0],
      focalPoint: [1, 0.2, 1],
      viewUp: [0, 1, 0],
      viewAngle: 60,
      clippingRange: [0.1, 10],
    });
    const draw = () => {
      renderWindow.render();
      const gl = view.getContext();
      const [width, height] = view.getSize();
      const picture = new ImageData(width, height);
      gl.readPixels(
        0,
        0,
        width,
        height,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        new Uint8Array(picture.data.buffer)
      );
      return picture;
    };
    const withoutMipmap = draw();
    texture.setMipmap(true);
    expect(countDifferingPixels(draw(), withoutMipmap)).toBe(0);
    gc.releaseResources();
  }
);
