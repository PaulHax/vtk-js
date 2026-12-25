import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/All';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkPiecewiseFunction from 'vtk.js/Sources/Common/DataModel/PiecewiseFunction';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkColorTransferFunction from 'vtk.js/Sources/Rendering/Core/ColorTransferFunction';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import {
  capture,
  createWebGPUView,
  lookDownZ,
  rgbaAt,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/test/pointGaussianTestUtils';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkRenderWindowInteractor from 'vtk.js/Sources/Rendering/Core/RenderWindowInteractor';
import vtkVolume from 'vtk.js/Sources/Rendering/Core/Volume';
import vtkVolumeMapper from 'vtk.js/Sources/Rendering/Core/VolumeMapper';
import testUtils, {
  skipVolumesOnSoftware,
} from 'vtk.js/Sources/Testing/testUtils';

const SIZE = 64;

// An unlit green rectangle over the left half of the view.
function createMesh(gc) {
  const source = gc.registerResource(
    vtkPlaneSource.newInstance({
      origin: [-3, -3, 4],
      point1: [0, -3, 4],
      point2: [-3, 3, 4],
    })
  );
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputConnection(source.getOutputPort());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  actor.getProperty().setColor(0, 1, 0);
  return actor;
}

// An opaque red volume that fills the view.
function createFillingVolume(gc) {
  const image = gc.registerResource(vtkImageData.newInstance());
  image.setDimensions(8, 8, 8);
  image.setOrigin(-3.5, -3.5, -3.5);
  image.getPointData().setScalars(
    vtkDataArray.newInstance({
      values: new Uint8Array(8 ** 3).fill(255),
      numberOfComponents: 1,
    })
  );
  const mapper = gc.registerResource(vtkVolumeMapper.newInstance());
  mapper.setInputData(image);
  mapper.setSampleDistance(0.2);
  // The shortest ray cast shader
  mapper.setBlendModeToMaximumIntensity();
  const volume = gc.registerResource(vtkVolume.newInstance());
  volume.setMapper(mapper);
  const color = gc.registerResource(vtkColorTransferFunction.newInstance());
  color.addRGBPoint(0, 1, 0, 0);
  color.addRGBPoint(255, 1, 0, 0);
  const opacity = gc.registerResource(vtkPiecewiseFunction.newInstance());
  opacity.addPoint(0, 1);
  opacity.addPoint(255, 1);
  volume.getProperty().setRGBTransferFunction(0, color);
  volume.getProperty().setScalarOpacity(0, opacity);
  return volume;
}

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'the first frame of a volume in async pipeline mode keeps it behind a mesh',
  async (context) => {
    const gc = testUtils.createGarbageCollector();
    try {
      const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
      const renderer = gc.registerResource(
        vtkRenderer.newInstance({ background: [0, 0, 1] })
      );
      renderWindow.addRenderer(renderer);
      const view = await createWebGPUView(gc, renderWindow, SIZE);
      skipVolumesOnSoftware(context, view);
      const interactor = gc.registerResource(
        vtkRenderWindowInteractor.newInstance()
      );
      interactor.setView(view);
      interactor.initialize();
      lookDownZ(renderer, 3);
      view.setPipelineCompileMode('async');
      const scene = { renderWindow, view };
      const colors = async () => {
        const image = await capture(scene);
        return [0.25, 0.75].map((x) => rgbaAt(image, x * SIZE, SIZE / 2));
      };

      renderer.addActor(createMesh(gc));
      renderWindow.render();
      await view.getDevice().waitForPendingPipelines();
      expect(await colors()).toEqual([
        [0, 255, 0, 255],
        [0, 0, 255, 255],
      ]);

      renderer.addVolume(createFillingVolume(gc));
      expect(await colors()).toEqual([
        [0, 255, 0, 255],
        [255, 0, 0, 255],
      ]);
    } finally {
      gc.releaseResources();
    }
  }
);
