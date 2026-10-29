import { it, expect } from 'vitest';
import { mat3, quat, vec3 } from 'gl-matrix';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import { createTrackedRenderView } from 'vtk.js/Sources/Testing/renderTestUtils';

import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkImageResliceMapper from 'vtk.js/Sources/Rendering/Core/ImageResliceMapper';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkPlane from 'vtk.js/Sources/Common/DataModel/Plane';

const dimensions = [32, 32, 15];
const minimum = [9, -7, 3];
const alphaMinimum = [-4, 12, 1];
const imageSize = 64;

function readImage(view) {
  const gl = view.getContext();
  const pixels = new Uint8Array(imageSize * imageSize * 4);
  gl.readPixels(0, 0, imageSize, imageSize, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  return pixels;
}

// The same voxels at the same physical positions, indexed from extentMinimum.
function shiftExtent(gc, reference, extentMinimum) {
  const shifted = gc.registerResource(vtkImageData.newInstance());
  shifted.setExtent(
    extentMinimum.flatMap((value, axis) => [
      value,
      value + dimensions[axis] - 1,
    ])
  );
  shifted.setSpacing(reference.getSpacing());
  shifted.setDirection(reference.getDirection());
  shifted.setOrigin(
    reference.indexToWorld(extentMinimum.map((value) => -value))
  );
  shifted.getPointData().setScalars(reference.getPointData().getScalars());
  return shifted;
}

for (const configuration of [
  {
    name: 'unit spacing',
    origin: [0, 0, 0],
    spacing: [1, 1, 1],
    direction: mat3.create(),
  },
  {
    name: 'rotation, signed spacing, and large world coordinates',
    origin: [1000000, -2000000, 3000000],
    spacing: [0.5, -1.5, 2],
    direction: mat3.fromQuat(
      mat3.create(),
      quat.fromEuler(quat.create(), 30, 20, 10)
    ),
  },
]) {
  it.skipIf(__VTK_TEST_NO_WEBGL__)(
    `renders equivalent nonzero extents without modifying input geometry (${configuration.name})`,
    () => {
      const gc = testUtils.createGarbageCollector();
      // A ramp in all three axes makes a misplaced texture sample visible,
      // even when the incorrect coordinates remain inside the texture. A
      // second input is the alpha of the first: its different ramp lets the
      // background through, so each input is checked on its own.
      const createReference = (scalarAt) => {
        const image = gc.registerResource(vtkImageData.newInstance());
        image.setDimensions(dimensions);
        image.setOrigin(configuration.origin);
        image.setSpacing(configuration.spacing);
        image.setDirection(configuration.direction);
        image.getPointData().setScalars(
          gc.registerResource(
            vtkDataArray.newInstance({
              name: 'scalars',
              values: Uint8Array.from(
                {
                  length: dimensions.reduce(
                    (product, size) => product * size,
                    1
                  ),
                },
                (_, index) =>
                  scalarAt(
                    index % dimensions[0],
                    Math.floor(index / dimensions[0]) % dimensions[1],
                    Math.floor(index / (dimensions[0] * dimensions[1]))
                  )
              ),
            })
          )
        );
        return image;
      };
      const reference = createReference((x, y, z) => x + y + 3 * z);
      const alpha = createReference((x, y, z) => 20 + 2 * x + 3 * y + 4 * z);
      // These metadata describe exactly the same physical voxel positions.
      // Rendering either image must preserve its original indexing convention.
      const shifted = shiftExtent(gc, reference, minimum);
      const shiftedAlpha = shiftExtent(gc, alpha, alphaMinimum);
      const scalars = reference.getPointData().getScalars();
      const originalExtent = [...shifted.getExtent()];
      const originalOrigin = [...shifted.getOrigin()];
      const originalSpacing = [...shifted.getSpacing()];
      const originalDirection = [...shifted.getDirection()];
      const originalValues = scalars.getData().slice();

      const centerIndex = dimensions.map((size) => (size - 1) / 2);
      const center = reference.indexToWorld(centerIndex);
      const directionAlong = (indexOffset) =>
        vec3.subtract(
          [],
          reference.indexToWorld(
            centerIndex.map((value, axis) => value + indexOffset[axis])
          ),
          center
        );
      const plane = gc.registerResource(vtkPlane.newInstance());
      plane.setOrigin(center);
      const mapper = gc.registerResource(vtkImageResliceMapper.newInstance());
      mapper.setSlicePlane(plane);
      mapper.setInputData(reference);
      mapper.addInputData(alpha);
      const actor = gc.registerResource(vtkImageSlice.newInstance());
      actor.setMapper(mapper);
      const color = gc.registerResource(vtkColorTransferFunction.newInstance());
      color.addRGBPoint(0, 0, 0, 0);
      color.addRGBPoint(255, 1, 1, 1);
      const opacity = gc.registerResource(vtkPiecewiseFunction.newInstance());
      opacity.addPoint(0, 1);
      opacity.addPoint(255, 1);
      actor.getProperty().setRGBTransferFunction(0, color);
      actor.getProperty().setPiecewiseFunction(0, opacity);

      const { renderer, renderWindow, view } = createTrackedRenderView(gc);
      view.setSize(imageSize, imageSize);
      renderer.setBackground(0, 0, 1);
      renderer.addActor(actor);
      const camera = renderer.getActiveCamera();
      camera.setParallelProjection(true);
      camera.setFocalPoint(...center);
      camera.setViewUp(directionAlong([0, 1, 0]));
      // Crop inside the slice so edge rasterization does not affect comparison.
      camera.setParallelScale(
        0.4 * Math.min(...configuration.spacing.slice(0, 2).map(Math.abs)) * 31
      );

      // The slice along the image z axis is drawn as one quad; the oblique
      // one goes through the cutter.
      for (const [sliceName, indexOffset] of [
        ['slice along z', [0, 0, 1]],
        ['oblique slice', [0.25, 0.25, 1]],
      ]) {
        const normal = vec3.normalize([], directionAlong(indexOffset));
        plane.setNormal(normal);
        camera.setPosition(...vec3.scaleAndAdd([], center, normal, 100));
        camera.setClippingRange(1, 200);
        for (const [inputsName, references, shiftedInputs] of [
          ['one input', [reference], [shifted]],
          [
            'two inputs with different extents',
            [reference, alpha],
            [shifted, shiftedAlpha],
          ],
        ]) {
          const render = (inputs) => {
            mapper.setInputData(inputs[1] ?? null, 1);
            mapper.setInputData(inputs[0], 0);
            renderWindow.render();
            return readImage(view);
          };
          const referencePixels = render(references);
          // A nonuniform image proves that a slice was actually drawn: in
          // grayscale, unless the blue background shows through.
          let lowest = 255;
          let highest = 0;
          let bluest = 0;
          for (let offset = 0; offset < referencePixels.length; offset += 4) {
            lowest = Math.min(lowest, referencePixels[offset]);
            highest = Math.max(highest, referencePixels[offset]);
            bluest = Math.max(
              bluest,
              referencePixels[offset + 2] - referencePixels[offset]
            );
          }
          expect(highest - lowest).toBeGreaterThan(10);
          expect(bluest > 10).toBe(references.length > 1);

          const shiftedPixels = render(shiftedInputs);
          let maximumDifference = 0;
          for (let offset = 0; offset < referencePixels.length; offset++) {
            maximumDifference = Math.max(
              maximumDifference,
              Math.abs(referencePixels[offset] - shiftedPixels[offset])
            );
          }
          expect(
            maximumDifference,
            `${sliceName}, ${inputsName}`
          ).toBeLessThanOrEqual(2);
        }
      }
      expect(shifted.getExtent()).toEqual(originalExtent);
      expect(shifted.getOrigin()).toEqual(originalOrigin);
      expect(shifted.getSpacing()).toEqual(originalSpacing);
      expect(shifted.getDirection()).toEqual(originalDirection);
      expect(shifted.getPointData().getScalars()).toBe(scalars);
      expect(scalars.getData()).toEqual(originalValues);
      gc.releaseResources();
    }
  );
}
