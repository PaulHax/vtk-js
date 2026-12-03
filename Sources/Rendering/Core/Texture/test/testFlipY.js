import { it, expect } from 'vitest';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkTexture from 'vtk.js/Sources/Rendering/Core/Texture';
import testUtils, { pixelAt } from 'vtk.js/Sources/Testing/testUtils';

const API = __VTK_TEST_WEBGPU__ ? 'WebGPU' : 'WebGL';
const SIZE = 32;
const RED = [255, 0, 0, 255];
const BLUE = [0, 0, 255, 255];

// A source with a red top half and a blue bottom half, for the texture setter
// of the given name.
async function makeSource(setter) {
  const canvas = document.createElement('canvas');
  canvas.width = 4;
  canvas.height = 4;
  const context = canvas.getContext('2d');
  context.fillStyle = 'red';
  context.fillRect(0, 0, 4, 2);
  context.fillStyle = 'blue';
  context.fillRect(0, 2, 4, 2);

  switch (setter) {
    case 'setImage': {
      const image = new Image();
      image.src = canvas.toDataURL();
      await image.decode();
      return image;
    }
    case 'setJsImageData':
      return context.getImageData(0, 0, 4, 4);
    case 'setImageBitmap':
      return createImageBitmap(canvas);
    default:
      return canvas;
  }
}

const setters = ['setImage', 'setCanvas', 'setJsImageData'];
if (API === 'WebGPU') {
  // WebGL cannot flip an ImageBitmap
  setters.push('setImageBitmap');
}

it.skipIf(__VTK_TEST_NO_WEBGL__ && !__VTK_TEST_WEBGPU__).each(setters)(
  'Test vtkTexture flipY with %s',
  async (setter) => {
    const gc = testUtils.createGarbageCollector();
    const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
    const renderer = gc.registerResource(vtkRenderer.newInstance());
    renderWindow.addRenderer(renderer);
    const view = gc.registerResource(renderWindow.newAPISpecificView(API));
    view.setContainer(testUtils.createRenderContainer(gc, SIZE));
    renderWindow.addView(view);
    view.setSize(SIZE, SIZE);

    const camera = renderer.getActiveCamera();
    camera.setParallelProjection(true);
    camera.setParallelScale(1);
    camera.setPosition(0, 0, 4);
    camera.setClippingRange(1, 8);

    // The left and the right half of the view show one source through two
    // textures.
    const source = await makeSource(setter);
    const [left, right] = [-1, 0].map((x) => {
      const plane = gc.registerResource(
        vtkPlaneSource.newInstance({
          origin: [x, -1, 0],
          point1: [x + 1, -1, 0],
          point2: [x, 1, 0],
        })
      );
      const mapper = gc.registerResource(vtkMapper.newInstance());
      mapper.setInputConnection(plane.getOutputPort());
      const actor = gc.registerResource(vtkActor.newInstance());
      actor.setMapper(mapper);
      actor.getProperty().setLighting(false);
      const texture = gc.registerResource(vtkTexture.newInstance());
      texture[setter](source);
      actor.addTexture(texture);
      renderer.addActor(actor);
      return texture;
    });

    const getTopColors = async () => {
      const capture = view.captureNextImage();
      renderWindow.render();
      const image = await testUtils.getImageDataFromURI(await capture);
      return [SIZE / 4, (3 * SIZE) / 4].map((x) => pixelAt(image, x, SIZE / 4));
    };

    right.setFlipY(false);
    expect(await getTopColors(), 'only the left texture is flipped').toEqual([
      RED,
      BLUE,
    ]);

    // Both textures are already on the GPU.
    left.setFlipY(false);
    right.setFlipY(true);
    expect(await getTopColors(), 'only the right texture is flipped').toEqual([
      BLUE,
      RED,
    ]);
  }
);
