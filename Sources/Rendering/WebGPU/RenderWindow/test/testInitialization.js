import { expect, it, onTestFinished, vi } from 'vitest';
import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkWebGPUConfiguration from 'vtk.js/Sources/Rendering/WebGPU/Configuration';
import vtkWebGPURenderWindow from 'vtk.js/Sources/Rendering/WebGPU/RenderWindow';

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'initializes only once across rendered frames until resources are released',
  async () => {
    const renderWindow = vtkRenderWindow.newInstance();
    const renderer = vtkRenderer.newInstance();
    renderer.setBackground(1, 0, 0);
    renderWindow.addRenderer(renderer);
    const view = vtkWebGPURenderWindow.newInstance();
    view.setSize(16, 16);
    renderWindow.addView(view);
    onTestFinished(() => {
      view.delete();
      renderer.delete();
      renderWindow.delete();
    });

    const initialized = vi.fn();
    view.onInitialized(initialized);
    const render = () => {
      const image = view.captureNextImage();
      renderWindow.render();
      return image;
    };
    const first = await render();
    expect(await render()).toBe(first);
    expect(initialized).toHaveBeenCalledOnce();

    view.releaseGraphicsResources();
    expect(await render()).toBe(first);
    expect(initialized).toHaveBeenCalledTimes(2);
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'discards a pending shared context and queued render on release',
  async () => {
    const configuration = vtkWebGPUConfiguration.newInstance();
    const view = vtkWebGPURenderWindow.newInstance({
      webGPUConfiguration: configuration,
    });
    onTestFinished(() => {
      view.delete();
      configuration.finalize();
      configuration.delete();
    });
    expect(await configuration.initialize()).toBe(true);
    const context = view.create3DContextAsync();
    view.releaseGraphicsResources();
    expect(await context).toBe(false);
    expect(view.getDevice()).toBeNull();
    expect(view.getContext()).toBeNull();

    const initialized = vi.fn();
    const traverse = vi.fn();
    view.onInitialized(initialized);
    view.setRenderPasses([{ traverse }]);
    view.traverseAllPasses();
    view.releaseGraphicsResources();
    const restored = new Promise((resolve) => view.onInitialized(resolve));
    view.initialize();
    await restored;
    expect(initialized).toHaveBeenCalledOnce();
    expect(traverse).not.toHaveBeenCalled();

    view.releaseGraphicsResources();
    const ready = new Promise((resolve) => view.onInitialized(resolve));
    view.traverseAllPasses();
    view.traverseAllPasses();
    await ready;
    expect(initialized).toHaveBeenCalledTimes(2);
    expect(traverse).toHaveBeenCalledOnce();
  }
);

it('deletes an owned WebGPU configuration with its view', () => {
  const view = vtkWebGPURenderWindow.newInstance();
  const configuration = view.getWebGPUConfiguration();
  view.delete();
  expect(configuration.isDeleted()).toBe(true);
});

it('releases render passes once when detaching and deleting a view', () => {
  const view = vtkWebGPURenderWindow.newInstance();
  const release = vi.fn();
  view.setRenderPasses([{ releaseGraphicsResources: release }]);
  view.releaseGraphicsResources();
  view.delete();
  expect(release).toHaveBeenCalledOnce();
  expect(() => view.delete()).not.toThrow();
});
