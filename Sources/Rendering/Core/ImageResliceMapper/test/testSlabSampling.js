import { it, expect } from 'vitest';
import testUtils, { pixelAt } from 'vtk.js/Sources/Testing/testUtils';

import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkImageResliceMapper from 'vtk.js/Sources/Rendering/Core/ImageResliceMapper';
import { SlabTypes } from 'vtk.js/Sources/Rendering/Core/ImageResliceMapper/Constants';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkPlane from 'vtk.js/Sources/Common/DataModel/Plane';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';

const webGPU = __VTK_TEST_WEBGPU__;
const skip = __VTK_TEST_NO_WEBGL__ && !webGPU;

// Each XY plane has a constant value, so the center pixel measures only the
// depth sampling. Uint8 data and a [0,255] grayscale table make the framebuffer
// channels directly comparable to scalar values, including these small sums.
function createSlabScene(
  gc,
  values,
  {
    spacing = [1, 1, 1],
    center = (values.length - 1) / 2,
    normal = [0, 0, 1],
    width = 16,
  } = {}
) {
  const image = gc.registerResource(vtkImageData.newInstance());
  image.setDimensions(width, width, values.length);
  image.setSpacing(spacing);
  image.getPointData().setScalars(
    gc.registerResource(
      vtkDataArray.newInstance({
        name: 'scalars',
        values: Uint8Array.from(
          { length: width * width * values.length },
          (_, index) => values[Math.floor(index / (width * width))]
        ),
      })
    )
  );

  const plane = gc.registerResource(vtkPlane.newInstance());
  const midpoint = (width - 1) / 2;
  const origin = image.indexToWorld([midpoint, midpoint, center]);
  plane.setOrigin(origin);
  plane.setNormal(normal);
  const mapper = gc.registerResource(vtkImageResliceMapper.newInstance());
  mapper.setInputData(image);
  mapper.setSlicePlane(plane);

  const color = gc.registerResource(vtkColorTransferFunction.newInstance());
  color.addRGBPoint(0, 0, 0, 0);
  color.addRGBPoint(255, 1, 1, 1);
  const opacity = gc.registerResource(vtkPiecewiseFunction.newInstance());
  opacity.addPoint(0, 1);
  opacity.addPoint(255, 1);
  const actor = gc.registerResource(vtkImageSlice.newInstance());
  actor.setMapper(mapper);
  const property = actor.getProperty();
  property.setInterpolationTypeToLinear();
  property.setColorWindow(255);
  property.setColorLevel(127.5);
  property.setRGBTransferFunction(0, color);
  property.setPiecewiseFunction(0, opacity);

  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  const view = gc.registerResource(
    renderWindow.newAPISpecificView(webGPU ? 'WebGPU' : 'WebGL')
  );
  view.setContainer(testUtils.createRenderContainer(gc));
  // An odd viewport puts pixel (32,32) on the exact central physical ray,
  // including when an oblique camera is rolled.
  view.setSize(65, 65);
  renderWindow.addView(view);
  renderer.setBackground(0, 0, 1);
  renderer.addActor(actor);
  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setFocalPoint(...origin);
  camera.setPosition(
    ...origin.map((value, axis) => value + 100 * normal[axis])
  );
  camera.setViewUp(0, 1, 0);
  camera.setParallelScale(8 * Math.abs(spacing[1]));
  renderer.resetCameraClippingRange();

  return {
    roll: (degrees) => camera.roll(degrees),
    async expectProjection(type, thickness, expected, trapezoid = 0) {
      mapper.setSlabType(type);
      mapper.setSlabThickness(thickness);
      mapper.setSlabTrapezoidIntegration(trapezoid);
      const captured = view.captureNextImage();
      renderWindow.render();
      const image = await testUtils.getImageDataFromURI(await captured);
      const pixel = pixelAt(image, 32, 32);
      for (let channel = 0; channel < 3; channel++) {
        expect(
          Math.abs(pixel[channel] - expected),
          `slab type ${type}, thickness ${thickness}, RGBA ${pixel}`
        ).toBeLessThanOrEqual(2);
      }
      expect(pixel[3]).toBe(255);
    },
  };
}

const slabTypes = [SlabTypes.MIN, SlabTypes.MAX, SlabTypes.MEAN, SlabTypes.SUM];

it.skipIf(skip)(
  'samples the selected slab without including bright neighboring slices',
  async () => {
    const gc = testUtils.createGarbageCollector();
    // The selected range is [5,9]. Samples outside it would interpolate the
    // bright slices at indices 4 and 10 into every result except MIN.
    const scene = createSlabScene(
      gc,
      [0, 10, 10, 10, 110, 10, 10, 10, 10, 10, 110, 10, 10, 10, 0]
    );
    const expected = [10, 10, 10, 90];
    for (const [index, type] of slabTypes.entries()) {
      await scene.expectProjection(type, 4, expected[index]);
    }
    // SUM retains sample-sum units; trapezoid integration halves the two ends.
    await scene.expectProjection(SlabTypes.SUM, 4, 80, 1);
    gc.releaseResources();
  }
);

for (const { thickness, expected, trapezoidExpected } of [
  {
    thickness: 0,
    expected: [40, 40, 40, 40],
    trapezoidExpected: [40, 40, 40, 40],
  },
  // A half-unit slab includes the center (40) and endpoints at +/-0.25 (30). SUM
  // adds no endpoints closer than half a voxel, so it stays as bright as a slice.
  {
    thickness: 0.5,
    expected: [30, 40, 100 / 3, 40],
    trapezoidExpected: [30, 40, 35, 40],
  },
  // One interval of at least half a voxel fits on either side, so the endpoints
  // at +/-0.6 (16) are the only samples next to the center. The trapezoidal MEAN
  // equals the linear-profile average, 28.
  {
    thickness: 1.2,
    expected: [16, 40, 72 / 3, 72],
    trapezoidExpected: [16, 40, 28, 56],
  },
  // Three intervals of 0.6 fit on either side: +/-0.6 (16), and 0 further out.
  {
    thickness: 3.6,
    expected: [0, 40, 72 / 7, 72],
    trapezoidExpected: [0, 40, 12, 72],
  },
]) {
  it.skipIf(skip)(
    `includes the center and endpoints of a slab with thickness ${thickness}`,
    async () => {
      const gc = testUtils.createGarbageCollector();
      const values = Array.from({ length: 15 }, (_, index) =>
        index === 7 ? 40 : 0
      );
      const scene = createSlabScene(gc, values);
      for (const [index, type] of slabTypes.entries()) {
        await scene.expectProjection(type, thickness, expected[index]);
        await scene.expectProjection(
          type,
          thickness,
          trapezoidExpected[index],
          1
        );
      }
      gc.releaseResources();
    }
  );
}

it.skipIf(skip)(
  'draws a slice and a slab in turn with one mapper',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const scene = createSlabScene(
      gc,
      Array.from({ length: 15 }, (_, index) => (index === 7 ? 40 : 0))
    );
    // The slab adds its endpoints at +/-0.6 (16) to the center (40)
    for (const [thickness, expected] of [
      [0, 40],
      [1.2, 72],
      [0, 40],
    ]) {
      await scene.expectProjection(SlabTypes.SUM, thickness, expected);
    }
    gc.releaseResources();
  }
);

it.skipIf(skip)(
  'uses spacing magnitudes when selecting the slab sample distance',
  async () => {
    const gc = testUtils.createGarbageCollector();
    // The smallest magnitude is 1, although the most negative component is -2.
    const scene = createSlabScene(gc, Array(15).fill(10), {
      spacing: [-2, 1, 1],
    });
    await scene.expectProjection(SlabTypes.MEAN, 4, 10);
    await scene.expectProjection(SlabTypes.SUM, 4, 90);
    gc.releaseResources();
  }
);

it.skipIf(skip)(
  'preserves uniform intensity with trapezoid integration, including clipped slabs',
  async () => {
    const gc = testUtils.createGarbageCollector();
    for (const { depth, center, thicknesses } of [
      { depth: 15, center: 7, thicknesses: [0, 0.5, 1, 1.2, 4] },
      { depth: 4, center: 0.25, thicknesses: [4, 100] },
    ]) {
      const scene = createSlabScene(gc, Array(depth).fill(90), { center });
      for (const thickness of thicknesses) {
        await scene.expectProjection(SlabTypes.MEAN, thickness, 90, 1);
      }
    }
    gc.releaseResources();
  }
);

it.skipIf(skip)(
  'keeps stepping independently of rejected samples near a volume edge',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const scene = createSlabScene(gc, Array(4).fill(10), { center: 0.25 });
    // Center and -0.5 are valid, followed by four valid positive offsets.
    await scene.expectProjection(SlabTypes.SUM, 4, 60);
    await scene.expectProjection(SlabTypes.MEAN, 4, 10);
    // Weight the first/last accepted samples, even when an end is clipped.
    await scene.expectProjection(SlabTypes.SUM, 4, 50, 1);
    // A much larger slab has eight samples inside the image's half-voxel box.
    await scene.expectProjection(SlabTypes.SUM, 100, 80);
    await scene.expectProjection(SlabTypes.MEAN, 100, 10);
    await scene.expectProjection(SlabTypes.SUM, 100, 70, 1);
    // An unbounded slab is the whole image too.
    for (const thickness of [Infinity, Number.MAX_VALUE]) {
      await scene.expectProjection(SlabTypes.SUM, thickness, 80);
      await scene.expectProjection(SlabTypes.MEAN, thickness, 10);
      await scene.expectProjection(SlabTypes.SUM, thickness, 70, 1);
    }
    gc.releaseResources();
  }
);

// The WebGL mapper draws nothing where the plane misses the image.
it.skipIf(!webGPU)(
  'keeps the mean of an image with one slice wherever the plane is',
  async () => {
    const gc = testUtils.createGarbageCollector();
    for (const center of [0, 0.4, 1, 2, 3, -3]) {
      const scene = createSlabScene(gc, [90], { center });
      await scene.expectProjection(SlabTypes.MEAN, 4, 90);
      await scene.expectProjection(SlabTypes.MEAN, 4, 90, 1);
    }
    gc.releaseResources();
  }
);

it.skipIf(skip)(
  'keeps the sample count when slab thickness and spacing round differently',
  async () => {
    const gc = testUtils.createGarbageCollector();
    // The thickness is 9 and 7 times the spacing, but in Float32 the first
    // ratio is slightly more than 9 and the second slightly less than 7.
    for (const { spacing, thickness, samples } of [
      { spacing: 0.01, thickness: 0.09, samples: 19 },
      { spacing: 0.3, thickness: 2.1, samples: 15 },
    ]) {
      const scene = createSlabScene(gc, Array(21).fill(10), {
        spacing: [1, 1, spacing],
      });
      await scene.expectProjection(SlabTypes.SUM, thickness, 10 * samples);
      await scene.expectProjection(
        SlabTypes.SUM,
        thickness,
        10 * (samples - 1),
        1
      );
    }
    gc.releaseResources();
  }
);

it.skipIf(skip)(
  'keeps anisotropic oblique sampling independent of camera roll',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const scene = createSlabScene(
      gc,
      Array.from({ length: 15 }, (_, z) => (z === 6 || z === 8 ? 100 : 0)),
      {
        width: 32,
        spacing: [0.1, 5, 1],
        normal: [Math.SQRT1_2, 0, Math.SQRT1_2],
      }
    );
    // The +/-1.4 world-unit samples nearly hit the two bright slices. Rolling
    // changes neither the central ray nor the physical sampling positions.
    await scene.expectProjection(SlabTypes.MAX, 4, 99);
    scene.roll(90);
    await scene.expectProjection(SlabTypes.MAX, 4, 99);
    gc.releaseResources();
  }
);
