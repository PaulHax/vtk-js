import { it, expect } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkImageMapper from 'vtk.js/Sources/Rendering/Core/ImageMapper';
import vtkImageProperty from 'vtk.js/Sources/Rendering/Core/ImageProperty';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';

const webGPU = __VTK_TEST_WEBGPU__;

it.skipIf(__VTK_TEST_NO_WEBGL__ && !webGPU)(
  'draws a prop with a property that is older than the last frame',
  async () => {
    const gc = testUtils.createGarbageCollector();
    function createProperty(color, opacity) {
      const colors = gc.registerResource(
        vtkColorTransferFunction.newInstance()
      );
      colors.addRGBPoint(0, ...color);
      const property = gc.registerResource(vtkImageProperty.newInstance());
      property.setRGBTransferFunction(0, colors);
      property.setOpacity(opacity);
      return property;
    }
    const red = createProperty([1, 0, 0], 1);
    const green = createProperty([0, 1, 0], 0.5);

    function createScene(property) {
      const mapper = gc.registerResource(vtkImageMapper.newInstance());
      mapper.setInputData(testUtils.createImage([4, 4, 1], [1, 1, 1]));
      const slice = gc.registerResource(vtkImageSlice.newInstance());
      slice.setMapper(mapper);
      slice.setProperty(property);
      const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
      const renderer = gc.registerResource(vtkRenderer.newInstance());
      renderWindow.addRenderer(renderer);
      renderer.addActor(slice);
      renderer.resetCamera();
      const view = gc.registerResource(
        renderWindow.newAPISpecificView(webGPU ? 'WebGPU' : 'WebGL')
      );
      view.setContainer(testUtils.createRenderContainer(gc));
      view.setSize(100, 100);
      renderWindow.addView(view);
      const draw = () => {
        const image = view.captureNextImage();
        renderWindow.render();
        return image;
      };
      return { slice, draw };
    }

    const expected = await createScene(green).draw();
    const { slice, draw } = createScene(red);
    expect(await draw()).not.toBe(expected);
    expect(slice.setProperty(green)).toBe(true);
    expect(await draw()).toBe(expected);
    expect(slice.setProperty(green)).toBe(false);
    gc.releaseResources();
  }
);
