import { expect, it, vi } from 'vitest';

import testUtils from 'vtk.js/Sources/Testing/testUtils';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkOpenGLTexture from 'vtk.js/Sources/Rendering/OpenGL/Texture';

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'uploads a compatible 3D subextent directly and restores unpack state',
  () => {
    const gc = testUtils.createGarbageCollector();
    const container = gc.registerDOMElement(document.createElement('div'));
    document.body.appendChild(container);
    const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
    const renderer = gc.registerResource(vtkRenderer.newInstance());
    renderWindow.addRenderer(renderer);
    const view = gc.registerResource(renderWindow.newAPISpecificView());
    view.setContainer(container);
    view.setSize(16, 16);
    renderWindow.addView(view);
    renderWindow.render();

    const texture = gc.registerResource(vtkOpenGLTexture.newInstance());
    texture.setOpenGLRenderWindow(view);
    const values = new Uint8Array(4 * 4 * 2 * 2);
    for (let i = 0; i < values.length; i++) values[i] = i;
    texture.create3DFromRaw({
      width: 4,
      height: 4,
      depth: 2,
      numComps: 2,
      dataType: 'Uint8Array',
      data: values,
    });

    const gl = view.getContext();
    const texSubImage3D = vi.spyOn(gl, 'texSubImage3D');
    const pixelStorei = vi.spyOn(gl, 'pixelStorei');
    texture.create3DFromRaw({
      width: 4,
      height: 4,
      depth: 2,
      numComps: 2,
      dataType: 'Uint8Array',
      data: values,
      updatedExtents: [[1, 2, 1, 2, 0, 1]],
    });

    expect(texSubImage3D).toHaveBeenCalledTimes(1);
    expect(texSubImage3D.mock.calls[0].at(-1)).toBe(values);
    expect(pixelStorei).toHaveBeenCalledWith(gl.UNPACK_ROW_LENGTH, 4);
    expect(pixelStorei).toHaveBeenCalledWith(gl.UNPACK_IMAGE_HEIGHT, 4);
    expect(pixelStorei).toHaveBeenCalledWith(gl.UNPACK_SKIP_PIXELS, 1);
    expect(pixelStorei).toHaveBeenCalledWith(gl.UNPACK_SKIP_ROWS, 1);
    expect(pixelStorei).toHaveBeenCalledWith(gl.UNPACK_SKIP_IMAGES, 0);
    expect(pixelStorei).toHaveBeenLastCalledWith(gl.UNPACK_SKIP_IMAGES, 0);

    texSubImage3D.mockRestore();
    pixelStorei.mockRestore();
    gc.releaseResources();
  }
);
