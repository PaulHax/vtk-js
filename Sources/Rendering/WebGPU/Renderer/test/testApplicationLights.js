import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import * as macro from 'vtk.js/Sources/macros';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkWebGPURenderer from 'vtk.js/Sources/Rendering/WebGPU/Renderer';
import { registerOverride } from 'vtk.js/Sources/Rendering/WebGPU/ViewNodeFactory';
import testUtils, { centerPixel } from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 32;

// A bright green light from the front, in the layout of the toolkit
const LIGHT = {
  LightPos: [0, 0, 0, 0],
  LightDir: [0, 0, 1, 0],
  LightColor: [0, 1, 0, 5],
  LightData: [1, 1, 1, 0],
  LightAttenuation: [1, 0, 0, 1],
};

registerOverride(
  'vtkRenderer',
  macro.newInstance((publicAPI, model, initialValues) => {
    vtkWebGPURenderer.extend(publicAPI, model, initialValues);
    publicAPI.updateSSBO = () => {
      if (model.SSBO.getSendTime() > 0) {
        return;
      }
      model.SSBO.clearData();
      model.SSBO.setNumberOfInstances(1);
      const names = Object.keys(LIGHT);
      names.forEach((name) => model.SSBO.addEntry(name, 'vec4<f32>'));
      names.forEach((name) =>
        model.SSBO.setAllInstancesFromArray(
          name,
          Float32Array.of(...LIGHT[name])
        )
      );
      model.SSBO.send(model._parent.getDevice());
    };
  }, 'vtkWebGPUApplicationRenderer')
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU renderer nodes of an application can fill the light buffer',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
    const renderer = gc.registerResource(
      vtkRenderer.newInstance({ background: [0, 0, 0] })
    );
    renderWindow.addRenderer(renderer);
    const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
    view.setContainer(testUtils.createRenderContainer(gc, SIZE));
    renderWindow.addView(view);
    view.setSize(SIZE, SIZE);

    const source = gc.registerResource(
      vtkPlaneSource.newInstance({
        origin: [-1, -1, 0],
        point1: [1, -1, 0],
        point2: [-1, 1, 0],
      })
    );
    const mapper = gc.registerResource(vtkMapper.newInstance());
    mapper.setInputConnection(source.getOutputPort());
    const actor = gc.registerResource(vtkActor.newInstance());
    actor.setMapper(mapper);
    renderer.addActor(actor);
    const camera = renderer.getActiveCamera();
    camera.setParallelProjection(true);
    camera.setParallelScale(1);
    camera.setPosition(0, 0, 4);
    camera.setClippingRange(1, 8);

    const image = view.captureNextImage();
    renderWindow.render();
    const [red, green, blue] = centerPixel(
      await testUtils.getImageDataFromURI(await image)
    );
    expect(green).toBeGreaterThan(200);
    expect([red, blue]).toEqual([0, 0]);
  }
);
