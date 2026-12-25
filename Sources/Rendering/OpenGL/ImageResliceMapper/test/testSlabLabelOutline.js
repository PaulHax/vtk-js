import { it, expect } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import { createTrackedRenderView } from 'vtk.js/Sources/Testing/renderTestUtils';

import vtkBoundingBox from 'vtk.js/Sources/Common/DataModel/BoundingBox';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkImageResliceMapper from 'vtk.js/Sources/Rendering/Core/ImageResliceMapper';
import { SlabTypes } from 'vtk.js/Sources/Rendering/Core/ImageResliceMapper/Constants';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkPlane from 'vtk.js/Sources/Common/DataModel/Plane';

const dimensions = [32, 32, 21];
const centerIndex = [15.5, 15.5, 10];
const viewSize = 128;

// Label 1 is drawn in red and label 2 in green, over black: 255 on a
// two-texel outline and 102 on the fill, whose opacity of 0.4 gives a whole
// number that every GPU rounds alike. The returned function renders one slab
// and reads back the whole view.
function createLabelScene(gc, { spacing, normal, labelAt }) {
  const image = gc.registerResource(vtkImageData.newInstance());
  image.setDimensions(dimensions);
  image.setSpacing(spacing);
  image.getPointData().setScalars(
    gc.registerResource(
      vtkDataArray.newInstance({
        name: 'labels',
        values: Uint8Array.from(
          { length: dimensions[0] * dimensions[1] * dimensions[2] },
          (_, index) =>
            labelAt(
              index % dimensions[0],
              Math.floor(index / dimensions[0]) % dimensions[1],
              Math.floor(index / (dimensions[0] * dimensions[1]))
            )
        ),
      })
    )
  );

  const plane = gc.registerResource(vtkPlane.newInstance());
  const origin = image.indexToWorld(centerIndex);
  plane.setOrigin(origin);
  plane.setNormal(normal);
  const mapper = gc.registerResource(vtkImageResliceMapper.newInstance());
  mapper.setInputData(image);
  mapper.setSlicePlane(plane);

  const color = gc.registerResource(vtkColorTransferFunction.newInstance());
  color.addRGBPoint(0, 0, 0, 0);
  color.addRGBPoint(1, 1, 0, 0);
  color.addRGBPoint(2, 0, 1, 0);
  const opacity = gc.registerResource(vtkPiecewiseFunction.newInstance());
  opacity.addPoint(0, 0);
  opacity.addPoint(1, 0.4);
  opacity.addPoint(2, 0.4);
  const actor = gc.registerResource(vtkImageSlice.newInstance());
  actor.setMapper(mapper);
  const property = actor.getProperty();
  property.setIndependentComponents(false);
  property.setUseLookupTableScalarRange(true);
  property.setInterpolationTypeToNearest();
  property.setRGBTransferFunction(0, color);
  property.setPiecewiseFunction(0, opacity);
  property.setUseLabelOutline(true);
  property.setLabelOutlineThickness([2, 2]);
  property.setLabelOutlineOpacity(1);

  const { renderer, renderWindow, view } = createTrackedRenderView(gc);
  view.setSize(viewSize, viewSize);
  renderer.setBackground(0, 0, 0);
  renderer.addActor(actor);
  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setFocalPoint(...origin);
  camera.setPosition(
    ...origin.map((value, axis) => value + 500 * plane.getNormal()[axis])
  );
  camera.setViewUp(0, 1, 0);
  camera.setParallelScale(16 * Math.max(...spacing));
  camera.setClippingRange(1, 1000);

  return {
    diagonal: vtkBoundingBox.getDiagonalLength(image.getBounds()),
    render(slabType, thickness) {
      mapper.setSlabType(slabType);
      mapper.setSlabThickness(thickness);
      renderWindow.render();
      const gl = view.getContext();
      const pixels = new Uint8Array(viewSize * viewSize * 4);
      gl.readPixels(
        0,
        0,
        viewSize,
        viewSize,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        pixels
      );
      return pixels;
    },
  };
}

// One channel of the pixel row through the view center
function centerRow(pixels, channel) {
  const start = (viewSize / 2) * viewSize * 4;
  return Array.from(
    { length: viewSize },
    (_, x) => pixels[start + 4 * x + channel]
  );
}

for (const spacing of [
  [1, 1, 1],
  [1, 1, 3],
  [0.5, 0.5, 0.2],
  [0.3, 0.7, 1.3],
]) {
  it.skipIf(__VTK_TEST_NO_WEBGL__)(
    `outlines a label once the slab reaches it, at any thickness (spacing ${spacing})`,
    () => {
      const gc = testUtils.createGarbageCollector();
      // One-voxel-thick plates, three slices in front of the slice plane and
      // four behind it: the slab reaches them at 5 and 7 slices of thickness.
      const plates = [
        { label: 1, channel: 0, slice: 13, minX: 4, maxX: 13, reachedAt: 50 },
        { label: 2, channel: 1, slice: 6, minX: 18, maxX: 27, reachedAt: 70 },
      ];
      const scene = createLabelScene(gc, {
        spacing,
        normal: [0, 0, 1],
        labelAt: (x, y, z) =>
          plates.find(
            ({ slice, minX, maxX }) =>
              z === slice && x >= minX && x <= maxX && y >= 8 && y <= 23
          )?.label ?? 0,
      });
      const empty = Array(viewSize).fill(0);
      for (const slabType of [SlabTypes.MAX, SlabTypes.MEAN]) {
        const reference = scene.render(slabType, 12 * spacing[2]);
        plates.forEach(({ channel }) => {
          const row = centerRow(reference, channel);
          // Outline on both sides of the fill
          expect(row.filter((value) => value === 255).length).toBeGreaterThan(
            2
          );
          expect(row.filter((value) => value === 102).length).toBeGreaterThan(
            2
          );
        });
        // Tenths of a slice; the exact ties at 50 and 70 are skipped.
        for (let tenths = 40; tenths <= 100; tenths++) {
          const pixels = scene.render(slabType, (tenths * spacing[2]) / 10);
          plates
            .filter(({ reachedAt }) => tenths !== reachedAt)
            .forEach(({ label, channel, reachedAt }) =>
              expect(
                centerRow(pixels, channel),
                `label ${label}, slab type ${slabType}, thickness ${tenths / 10} slices`
              ).toEqual(
                tenths > reachedAt ? centerRow(reference, channel) : empty
              )
            );
        }
      }
      gc.releaseResources();
    }
  );
}

for (const spacing of [
  [1, 1, 1],
  [0.6, 1, 2.5],
]) {
  it.skipIf(__VTK_TEST_NO_WEBGL__)(
    `keeps oblique slab label samples fixed while the thickness changes (spacing ${spacing})`,
    () => {
      const gc = testUtils.createGarbageCollector();
      // A ball and a few single voxels: an oblique ray crosses voxel corners
      // over less than a sample step, so the labels found depend on where the
      // samples lie along the ray.
      const voxels = [
        [20, 20, 4],
        [22, 12, 15],
        [14, 22, 12],
        [24, 24, 9],
      ];
      const scene = createLabelScene(gc, {
        spacing,
        normal: [1, 1, 1],
        labelAt: (x, y, z) => {
          if (Math.hypot(x - 10, y - 12, z - 14) <= 3.2) {
            return 1;
          }
          return voxels.some(([i, j, k]) => i === x && j === y && k === z)
            ? 2
            : 0;
        },
      });
      // Every slab below contains the whole image.
      const reference = scene.render(SlabTypes.MAX, 2 * scene.diagonal);
      expect(reference.filter((value) => value === 255).length).toBeGreaterThan(
        viewSize * viewSize + 100
      );
      for (const factor of [2.1, 2.37, 3, 10]) {
        expect(
          scene.render(SlabTypes.MAX, factor * scene.diagonal),
          `thickness of ${factor} diagonals`
        ).toEqual(reference);
      }
      // Labels are found the same way for every slab type.
      expect(scene.render(SlabTypes.MEAN, 2 * scene.diagonal)).toEqual(
        reference
      );
      expect(
        scene.render(SlabTypes.MEAN, 0.3 * scene.diagonal),
        'slab inside the image'
      ).toEqual(scene.render(SlabTypes.MAX, 0.3 * scene.diagonal));
      gc.releaseResources();
    }
  );
}
