import macro from 'vtk.js/Sources/macros';
import vtkWebGPUBufferManager from 'vtk.js/Sources/Rendering/WebGPU/BufferManager';

const { BufferUsage } = vtkWebGPUBufferManager;

/**
 * Create a bindable for a read only storage buffer that the shader reads as
 * `array<elementType>`. The bind group gets a new entry when setBuffer()
 * changes the buffer.
 * @param {string} label The name of the array in the shader
 * @param {string} elementType The WGSL element type, for example 'u32'
 */
export function newStorageArray(label, elementType) {
  const bindGroupTime = {};
  macro.obj(bindGroupTime, { mtime: 0 });
  let buffer = null;

  return {
    getLabel: () => label,
    getBuffer: () => buffer,
    setBuffer: (newBuffer) => {
      if (newBuffer !== buffer) {
        buffer = newBuffer;
        bindGroupTime.modified();
      }
    },
    getBindGroupTime: () => bindGroupTime,
    getBindGroupLayoutEntry: () => ({
      buffer: { type: 'read-only-storage' },
    }),
    getBindGroupEntry: () => ({
      resource: { buffer: buffer.getHandle() },
    }),
    getShaderCode: (binding, group) =>
      `@binding(${binding}) @group(${group}) var<storage, read> ${label}: array<${elementType}>;`,
  };
}

/**
 * Write data at the start of the storage array's buffer, or replace the buffer
 * with a new one when the data does not fit.
 */
export function setStorageArrayData(device, storage, data) {
  const buffer = storage.getBuffer();
  if (buffer && buffer.getSizeInBytes() >= data.byteLength) {
    device.getHandle().queue.writeBuffer(buffer.getHandle(), 0, data);
    return;
  }
  storage.setBuffer(
    device.getBufferManager().getBuffer({
      usage: BufferUsage.Storage,
      label: storage.getLabel(),
      // The shared buffer helper copies a typed array's entire backing store.
      nativeArray:
        data.byteOffset || data.byteLength !== data.buffer.byteLength
          ? data.slice()
          : data,
    })
  );
  buffer?.getHandle().destroy();
}

/** Destroy the storage array's buffer and unbind it. */
export function releaseStorageArray(storage) {
  storage.getBuffer()?.getHandle().destroy();
  storage.setBuffer(null);
}

/** The size in bytes of the largest storage buffer that a shader can bind. */
export function getStorageBufferLimit(device) {
  const { maxBufferSize, maxStorageBufferBindingSize } =
    device.getHandle().limits;
  return Math.min(maxBufferSize, maxStorageBufferBindingSize);
}

export default {
  newStorageArray,
  setStorageArrayData,
  releaseStorageArray,
  getStorageBufferLimit,
};
