import { it, expect, vi } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import { createTrackedRenderView } from 'vtk.js/Sources/Testing/renderTestUtils';

import vtkImageResliceMapper from 'vtk.js/Sources/Rendering/Core/ImageResliceMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkPlane from 'vtk.js/Sources/Common/DataModel/Plane';
import { SlabTypes } from 'vtk.js/Sources/Rendering/Core/ImageResliceMapper/Constants';

function createSlab(gc, { spacing = 1, origin = [0, 0, 0], ...slab } = {}) {
  const image = testUtils.createImage(
    [16, 16, 16],
    [spacing, spacing, spacing]
  );
  image.setOrigin(origin);
  const mapper = gc.registerResource(
    vtkImageResliceMapper.newInstance({ slabThickness: 2, ...slab })
  );
  mapper.setInputData(image);
  mapper.setSlicePlane(
    gc.registerResource(
      vtkPlane.newInstance({ normal: [0, 1, 1], origin: image.getCenter() })
    )
  );
  const actor = gc.registerResource(vtkImageSlice.newInstance());
  actor.setMapper(mapper);
  return actor;
}

function createView({ onTestFinished }) {
  const gc = testUtils.createGarbageCollector();
  onTestFinished(() => gc.releaseResources());
  const { renderer, renderWindow, view } = createTrackedRenderView(gc);
  const createProgram = vi.spyOn(view.getContext(), 'createProgram');
  onTestFinished(() => createProgram.mockRestore());
  return { gc, renderer, renderWindow, view, createProgram };
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'draws different slabs with one shader program',
  async (context) => {
    const { gc, renderer, renderWindow, view, createProgram } =
      createView(context);

    // Side by side, and different in every value a slab passes to the program:
    // the large image also makes its geometry use a shift and scale
    renderer.addActor(
      createSlab(gc, {
        slabThickness: 2.7,
        slabType: SlabTypes.MEAN,
        slabTrapezoidIntegration: 1,
      })
    );
    renderer.addActor(
      createSlab(gc, {
        spacing: 3,
        origin: [20, 0, 0],
        slabThickness: 12,
        slabType: SlabTypes.MAX,
      })
    );
    renderer.resetCamera();
    const firstImage = view.captureNextImage();
    renderWindow.render();
    expect(createProgram).toHaveBeenCalledTimes(1);

    // Nothing is rebuilt, so the first slab draws with a program that still
    // holds the values of the second one
    const secondImage = view.captureNextImage();
    renderWindow.render();
    expect(await secondImage).toBe(await firstImage);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'compiles no program for another slice, slab thickness or mapper',
  (context) => {
    const { gc, renderer, renderWindow, view, createProgram } =
      createView(context);

    // A translucent slab with a depth pass alternates between two programs
    const addSlab = () => {
      const actor = createSlab(gc);
      actor.getProperty().setOpacity(0.5);
      renderer.addActor(actor);
      return actor;
    };
    const renderSlab = (actor, z) => {
      actor.getMapper().getSlicePlane().setOrigin(0, 0, z);
      actor.getMapper().setSlabThickness(z);
      view.getRenderPasses()[0].requestDepth();
      renderWindow.render();
    };

    const slab = addSlab();
    renderer.resetCamera();
    renderSlab(slab, 2);
    const programCount = createProgram.mock.calls.length;
    renderSlab(slab, 3);
    renderSlab(slab, 4);
    expect(createProgram).toHaveBeenCalledTimes(programCount);

    renderer.removeActor(slab);
    renderSlab(addSlab(), 5);
    expect(createProgram).toHaveBeenCalledTimes(programCount);
  }
);
