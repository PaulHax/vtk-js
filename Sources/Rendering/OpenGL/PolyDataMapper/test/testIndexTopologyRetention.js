import { expect, it, vi } from 'vitest';

import testUtils from 'vtk.js/Sources/Testing/testUtils';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'retains indices for vertex-only changes and rebuilds after topology changes',
  () => {
    const gc = testUtils.createGarbageCollector();
    const container = gc.registerDOMElement(document.createElement('div'));
    document.body.appendChild(container);
    const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
    const renderer = gc.registerResource(vtkRenderer.newInstance());
    renderWindow.addRenderer(renderer);
    const view = gc.registerResource(renderWindow.newAPISpecificView());
    view.setContainer(container);
    view.setSize(32, 32);
    renderWindow.addView(view);

    const polyData = gc.registerResource(vtkPolyData.newInstance());
    polyData
      .getPoints()
      .setData(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), 3);
    polyData.getPolys().setData(new Uint16Array([3, 0, 1, 2, 3, 0, 2, 3]));
    const mapper = gc.registerResource(vtkMapper.newInstance());
    mapper.setInputData(polyData);
    mapper.setScalarVisibility(false);
    const actor = gc.registerResource(vtkActor.newInstance());
    actor.setMapper(mapper);
    actor.getProperty().setLighting(false);
    renderer.addActor(actor);
    renderer.resetCamera();
    renderWindow.render();

    const gl = view.getContext();
    const bufferData = vi.spyOn(gl, 'bufferData');
    polyData
      .getPoints()
      .setData(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0.1, 0, 1, 0]), 3);
    renderWindow.render();
    expect(
      bufferData.mock.calls.some(
        ([target]) => target === gl.ELEMENT_ARRAY_BUFFER
      )
    ).toBe(false);

    bufferData.mockClear();
    polyData.getPolys().setData(new Uint16Array([3, 0, 1, 3, 3, 1, 2, 3]));
    renderWindow.render();
    expect(
      bufferData.mock.calls.some(
        ([target]) => target === gl.ELEMENT_ARRAY_BUFFER
      )
    ).toBe(true);

    bufferData.mockRestore();
    gc.releaseResources();
  }
);
