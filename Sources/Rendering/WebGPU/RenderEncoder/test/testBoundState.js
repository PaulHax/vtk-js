import { expect, it, onTestFinished, vi } from 'vitest';

import vtkWebGPUConfiguration from 'vtk.js/Sources/Rendering/WebGPU/Configuration';
import vtkWebGPURenderEncoder from 'vtk.js/Sources/Rendering/WebGPU/RenderEncoder';

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'sets a buffer or bind group once on each pass whose handle nobody else has',
  async () => {
    const configuration = vtkWebGPUConfiguration.newInstance();
    onTestFinished(() => {
      vi.restoreAllMocks();
      configuration.finalize();
      configuration.delete();
    });
    expect(await configuration.initialize()).toBe(true);
    const device = configuration.getDevice();
    const texture = device.createTexture({
      size: [4, 4],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const buffer = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX,
    });
    const bindGroup = device.createBindGroup({
      layout: device.createBindGroupLayout({ entries: [] }),
      entries: [],
    });
    const description = {
      colorAttachments: [
        { view: texture.createView(), loadOp: 'clear', storeOp: 'store' },
      ],
    };
    const encoder = vtkWebGPURenderEncoder.newInstance();
    encoder.setDescription(description);

    const setters = ['setVertexBuffer', 'setIndexBuffer', 'setBindGroup'].map(
      (name) => vi.spyOn(GPURenderPassEncoder.prototype, name)
    );
    const bindTwice = () => {
      for (let i = 0; i < 2; i++) {
        encoder.setVertexBuffer(0, buffer);
        encoder.setIndexBuffer(buffer, 'uint32');
        encoder.setBindGroup(0, bindGroup);
      }
    };
    const commandEncoder = device.createCommandEncoder();
    encoder.begin(commandEncoder);
    bindTwice();
    encoder.end();
    setters.forEach((setter) => expect(setter).toHaveBeenCalledTimes(1));

    // A binding with an offset is another one than the whole buffer.
    encoder.begin(commandEncoder);
    encoder.setVertexBuffer(0, buffer, 4);
    encoder.setIndexBuffer(buffer, 'uint32', 4);
    encoder.setBindGroup(0, bindGroup, []);
    bindTwice();
    encoder.end();
    setters.forEach((setter) => expect(setter).toHaveBeenCalledTimes(3));

    // The owner of the handle can set others at any time.
    encoder.begin(commandEncoder);
    encoder.getHandle();
    bindTwice();
    encoder.end();
    setters.forEach((setter) => expect(setter).toHaveBeenCalledTimes(5));

    encoder.setHandle(commandEncoder.beginRenderPass(description));
    bindTwice();
    encoder.end();
    setters.forEach((setter) => expect(setter).toHaveBeenCalledTimes(7));
  }
);
