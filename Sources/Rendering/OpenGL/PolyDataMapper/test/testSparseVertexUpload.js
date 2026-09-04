import { expect, it, vi } from 'vitest';

import testUtils from 'vtk.js/Sources/Testing/testUtils';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'updates a declared mesh vertex range without replacing the buffer',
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
    const bufferSubData = vi.spyOn(gl, 'bufferSubData');
    const points = polyData.getPoints();
    points.getData().set([1, 1, 0.1], 6);
    points.dataChange(6, 9);
    renderWindow.render();

    expect(
      bufferSubData.mock.calls.some(
        ([target, byteOffset, values]) =>
          target === gl.ARRAY_BUFFER && byteOffset === 24 && values.length === 3
      )
    ).toBe(true);
    expect(
      bufferData.mock.calls.some(([target]) => target === gl.ARRAY_BUFFER)
    ).toBe(false);

    bufferSubData.mockRestore();
    bufferData.mockRestore();
    gc.releaseResources();
  }
);
