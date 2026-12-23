import { expect, it, vi } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import {
  createConeActor,
  createTrackedRenderView,
  renderToImage,
} from 'vtk.js/Sources/Testing/renderTestUtils';

import vtkImageCPRMapper from 'vtk.js/Sources/Rendering/Core/ImageCPRMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';

function createCurvedReformationSlice(gc) {
  const centerline = gc.registerResource(vtkPolyData.newInstance());
  centerline.getPoints().setData(Float32Array.from([8, 8, 0, 8, 8, 15]), 3);
  centerline.getLines().setData(Uint16Array.from([2, 0, 1]));
  const mapper = gc.registerResource(vtkImageCPRMapper.newInstance());
  mapper.setImageData(testUtils.createImage([16, 16, 16], [1, 1, 1]));
  mapper.setCenterlineData(centerline);
  mapper.setUseUniformOrientation(true);
  mapper.setWidth(16);
  const slice = gc.registerResource(vtkImageSlice.newInstance());
  slice.setMapper(mapper);
  slice.setForceOpaque(true);
  return slice;
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'draws its colors after throwing while it renders depth',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, renderWindow, view } = createTrackedRenderView(gc);
    renderer.addActor(createCurvedReformationSlice(gc));
    renderer.resetCamera();
    const expected = view.captureNextImage();
    renderWindow.render();

    // Only the translucent pass draws this mapper for depth, into a
    // framebuffer it owns and after the slice has drawn its colors, so the
    // throw has to come from that second draw.
    const cone = createConeActor(gc, { opacity: 0.5 });
    renderer.addActor(cone);
    const gl = view.getContext();
    const drawArrays = gl.drawArrays.bind(gl);
    vi.spyOn(gl, 'drawArrays').mockImplementation((...args) => {
      if (view.getActiveFramebuffer()) {
        throw new Error('draw failed');
      }
      drawArrays(...args);
    });
    expect(() => renderWindow.render()).toThrow('draw failed');
    vi.restoreAllMocks();

    renderer.removeActor(cone);
    expect(await renderToImage(view)).toBe(await expected);
    gc.releaseResources();
  }
);
