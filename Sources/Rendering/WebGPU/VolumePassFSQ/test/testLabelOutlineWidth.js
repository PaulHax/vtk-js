import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/Misc/RenderingAPIs';
import 'vtk.js/Sources/Rendering/Profiles/Volume';
import macro from 'vtk.js/Sources/macros';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import {
  capture,
  createWebGPUView,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkRenderWindowInteractor from 'vtk.js/Sources/Rendering/Core/RenderWindowInteractor';
import vtkVolume from 'vtk.js/Sources/Rendering/Core/Volume';
import vtkVolumeMapper from 'vtk.js/Sources/Rendering/Core/VolumeMapper';
import { BlendMode } from 'vtk.js/Sources/Rendering/Core/VolumeMapper/Constants';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import vtkWebGPUVolumePass from 'vtk.js/Sources/Rendering/WebGPU/VolumePass';
import testUtils, {
  skipVolumesOnSoftware,
} from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 200;
const DIMENSION = 11;
const SPACING = 20;
// The label covers these canvas pixels, in x and in y.
const LABEL_START = { x: 48, y: 52 };
const LABEL_SIZE = 100;

// A label of 5 x 5 voxels in the middle of every slice, in the last component.
function createLabelmap(gc, numberOfComponents) {
  const image = gc.registerResource(vtkImageData.newInstance());
  image.setDimensions(DIMENSION, DIMENSION, 3);
  image.setSpacing(SPACING, SPACING, SPACING);
  image.setOrigin(-102, -102, -SPACING);
  const inLabel = (index) => index >= 3 && index <= 7;
  const values = new Uint8Array(3 * DIMENSION ** 2 * numberOfComponents);
  for (let voxel = 0; voxel < 3 * DIMENSION ** 2; voxel++) {
    const i = voxel % DIMENSION;
    const j = Math.floor(voxel / DIMENSION) % DIMENSION;
    if (inLabel(i) && inLabel(j)) {
      values[(voxel + 1) * numberOfComponents - 1] = 1;
    }
  }
  image
    .getPointData()
    .setScalars(vtkDataArray.newInstance({ numberOfComponents, values }));
  return image;
}

function setColor(gc, property, component, rgb, alpha) {
  const color = gc.registerResource(vtkColorTransferFunction.newInstance());
  color.addRGBPoint(0, 0, 0, 0);
  color.addRGBPoint(1, ...rgb);
  const opacity = gc.registerResource(vtkPiecewiseFunction.newInstance());
  opacity.addPoint(0, 0);
  opacity.addPoint(1, alpha);
  property.setRGBTransferFunction(component, color);
  property.setScalarOpacity(component, opacity);
}

// Volumes that show a red outline inside the border of their label and nothing
// else, and the clipping range that shows them.
const volumes = {
  'a label outline': {
    // The outline is found where the ray enters: inside the middle slice.
    clippingRange: [99.9, 100.1],
    numberOfComponents: 1,
    setup(gc, volume) {
      const property = volume.getProperty();
      setColor(gc, property, 0, [1, 0, 0], 0);
      property.setInterpolationTypeToNearest();
      property.setUseLabelOutline(true);
      property.setLabelOutlineOpacity(1);
    },
  },
  'a projected label edge': {
    clippingRange: [1, 200],
    numberOfComponents: 2,
    setup(gc, volume) {
      const property = volume.getProperty();
      volume.getMapper().setBlendMode(BlendMode.LABELMAP_EDGE_PROJECTION_BLEND);
      property.setIndependentComponents(true);
      setColor(gc, property, 0, [0, 0, 0], 0);
      setColor(gc, property, 1, [1, 0, 0], 1);
      property.setForceNearestInterpolation(1, true);
    },
  },
};

// The red pixels of a line across the renderer, which fills the image or the
// middle of a wider one.
const redRun = ({ data, width }, isRow, line) =>
  Array.from({ length: SIZE }, (_, i) => i).filter((i) => {
    const [x, y] = isRow ? [i, line] : [line, i];
    return data[4 * (y * width + (width - SIZE) / 2 + x)] > 127;
  });

// The pixels of a line that crosses the outline away from its corners.
function outlineRun(start, width) {
  const run = (first) => Array.from({ length: width }, (_, i) => first + i);
  return [...run(start), ...run(start + LABEL_SIZE - width)];
}

// Shows one of the volumes, and returns a function that draws it and checks the
// width of its outline.
async function createScene(gc, context, name) {
  const { clippingRange, numberOfComponents, setup } = volumes[name];
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(
    vtkRenderer.newInstance({ background: [0, 0, 0] })
  );
  renderWindow.addRenderer(renderer);
  const view = await createWebGPUView(gc, renderWindow, SIZE);
  skipVolumesOnSoftware(context, view);
  const forwardPass = gc.registerResource(vtkWebGPUForwardPass.newInstance());
  view.setRenderPasses([forwardPass]);
  const interactor = gc.registerResource(
    vtkRenderWindowInteractor.newInstance()
  );
  interactor.setView(view);
  interactor.initialize();

  const mapper = gc.registerResource(vtkVolumeMapper.newInstance());
  mapper.setInputData(createLabelmap(gc, numberOfComponents));
  mapper.setSampleDistance(5);
  // While the interactor animates, one ray for 4 x 4 canvas pixels.
  mapper.setInitialInteractionScale(16);
  const volume = gc.registerResource(vtkVolume.newInstance());
  volume.setMapper(mapper);
  setup(gc, volume);
  renderer.addVolume(volume);
  // One world unit is one canvas pixel.
  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(SIZE / 2);
  camera.setFocalPoint(0, 0, 0);
  camera.setPosition(0, 0, 100);
  camera.setClippingRange(...clippingRange);

  const expectOutline = async (thickness, expectedWidth) => {
    volume.getProperty().setLabelOutlineThickness(thickness);
    const image = await capture({ renderWindow, view });
    const lines = Array.from({ length: 60 }, (_, i) => 70 + i);
    lines.forEach((line) => {
      expect(redRun(image, true, line)).toEqual(
        outlineRun(LABEL_START.x, expectedWidth)
      );
      expect(redRun(image, false, line)).toEqual(
        outlineRun(LABEL_START.y, expectedWidth)
      );
    });
  };
  return { expectOutline, forwardPass, interactor, renderer, view };
}

it.skipIf(!__VTK_TEST_WEBGPU__).for(Object.keys(volumes))(
  '%s keeps its width in canvas pixels, and at least one ray, in a small ray cast',
  async (name, context) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { expectOutline, forwardPass, interactor, renderer, view } =
        await createScene(gc, context, name);
      await expectOutline(1, 1);
      await expectOutline(4, 4);
      forwardPass.setImageReductionFactor(2);
      await expectOutline(4, 4);
      forwardPass.setImageReductionFactor(4);
      await expectOutline(1, 4);
      forwardPass.setImageReductionFactor(1);
      interactor.requestAnimation('test');
      await expectOutline(1, 4);
      interactor.cancelAnimation('test', true);

      view.setSize(3 * SIZE, SIZE);
      renderer.setViewport(1 / 3, 0, 2 / 3, 1);
      await expectOutline(1, 1);
      forwardPass.setImageReductionFactor(4);
      await expectOutline(1, 4);
    } finally {
      gc.releaseResources();
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__).for(Object.keys(volumes))(
  '%s keeps its width in a volume pass of an application that casts the rays',
  async (name, context) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const { expectOutline, forwardPass } = await createScene(
        gc,
        context,
        name
      );
      const newVolumePass = macro.newInstance((publicAPI, model, values) => {
        vtkWebGPUVolumePass.extend(publicAPI, model, values);
        publicAPI.rayCastPass = (viewNode, renNode, castVolumes) => {
          const encoder = model._clearEncoder;
          encoder.attachTextureViews();
          encoder.begin(viewNode.getCommandEncoder());
          encoder.getHandle().setViewport(0, 0, SIZE, SIZE, 0, 1);
          model.fullScreenQuad.setWebGPURenderer(renNode);
          model.fullScreenQuad.setVolumes(castVolumes);
          model.fullScreenQuad.prepareAndDraw(encoder);
          encoder.end();
        };
      });
      forwardPass.setVolumePass(gc.registerResource(newVolumePass()));
      await expectOutline(1, 1);
      await expectOutline(4, 4);
    } finally {
      gc.releaseResources();
    }
  }
);
