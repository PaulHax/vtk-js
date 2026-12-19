import { expect, it, onTestFinished } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Volume';
import vtkRTAnalyticSource from 'vtk.js/Sources/Filters/Sources/RTAnalyticSource';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkVolume from 'vtk.js/Sources/Rendering/Core/Volume';
import vtkVolumeMapper from 'vtk.js/Sources/Rendering/Core/VolumeMapper';
import vtkRenderPass from 'vtk.js/Sources/Rendering/SceneGraph/RenderPass';
import vtkWebGPUConfiguration from 'vtk.js/Sources/Rendering/WebGPU/Configuration';
import vtkWebGPURenderWindow from 'vtk.js/Sources/Rendering/WebGPU/RenderWindow';
import testUtils from 'vtk.js/Sources/Testing/testUtils';

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'releases a shared volume texture after its last view lets go',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const configuration = gc.registerResource(
      vtkWebGPUConfiguration.newInstance()
    );
    onTestFinished(configuration.finalize);
    const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
    const renderer = gc.registerResource(vtkRenderer.newInstance());
    renderWindow.addRenderer(renderer);
    const source = gc.registerResource(vtkRTAnalyticSource.newInstance());
    const mapper = gc.registerResource(vtkVolumeMapper.newInstance());
    mapper.setInputConnection(source.getOutputPort());
    const volume = gc.registerResource(vtkVolume.newInstance());
    volume.setMapper(mapper);
    renderer.addVolume(volume);

    // Build the volume nodes without requiring the ray casting shader.
    const views = [0, 1].map(() => {
      const view = gc.registerResource(
        vtkWebGPURenderWindow.newInstance({
          webGPUConfiguration: configuration,
        })
      );
      renderWindow.addView(view);
      const pass = gc.registerResource(
        vtkRenderPass.newInstance({ preDelegateOperations: ['buildPass'] })
      );
      view.setRenderPasses([pass]);
      return view;
    });
    const ready = views.map(
      (view) => new Promise((resolve) => view.onInitialized(resolve))
    );
    renderWindow.render();
    await Promise.all(ready);

    const device = views[0].getDevice();
    const [first, second] = views.map((view) =>
      device
        .getTextureManager()
        .getTextureForImageData(source.getOutputData(), {
          owner: view.getViewNodeFor(volume),
        })
    );
    expect(first).toBe(second);

    // A released view has no device left when it is deleted, so the release
    // itself must let go.
    views[0].releaseGraphicsResources();
    views[0].delete();
    device.submitCommandEncoder(device.createCommandEncoder());
    expect(first.getHandle()).not.toBeNull();
    views[1].delete();
    device.submitCommandEncoder(device.createCommandEncoder());
    expect(first.getHandle()).toBeNull();
  }
);
