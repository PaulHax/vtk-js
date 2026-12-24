import { it, expect } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import {
  createTrackedRenderView,
  readCenterPixel,
} from 'vtk.js/Sources/Testing/renderTestUtils';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkTexture from 'vtk.js/Sources/Rendering/Core/Texture';

const WHITE = [255, 255, 255, 255];
const RED = [255, 0, 0, 255];
const GRAY = [51, 51, 51, 255];

function createTexturedSquare(gc, texture) {
  const { renderer, renderWindow, view } = createTrackedRenderView(gc);
  const plane = gc.registerResource(vtkPlaneSource.newInstance());
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(plane.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  actor.addTexture(texture);
  renderer.addActor(actor);
  renderer.resetCamera();
  return () => {
    renderWindow.render();
    return Array.from(readCenterPixel(view));
  };
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'draws a texture that gets or changes its image after the first frame',
  () => {
    const gc = testUtils.createGarbageCollector();
    const texture = gc.registerResource(
      vtkTexture.newInstance({ resizable: true })
    );
    const draw = createTexturedSquare(gc, texture);
    expect(draw()).toEqual(WHITE);

    texture.setJsImageData(new ImageData(new Uint8ClampedArray(RED), 1, 1));
    expect(draw()).toEqual(RED);

    const image = gc.registerResource(vtkImageData.newInstance());
    image.setDimensions(1, 1, 1);
    image
      .getPointData()
      .setScalars(vtkDataArray.newInstance({ values: Uint8Array.of(51) }));
    texture.setInputData(image);
    expect(draw()).toEqual(GRAY);
    gc.releaseResources();
  }
);
