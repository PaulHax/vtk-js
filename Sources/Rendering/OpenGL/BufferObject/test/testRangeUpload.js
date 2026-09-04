import { expect, it, vi } from 'vitest';

import vtkBufferObject from 'vtk.js/Sources/Rendering/OpenGL/BufferObject';
import { ObjectType } from 'vtk.js/Sources/Rendering/OpenGL/BufferObject/Constants';

it('allocates dynamic storage and updates a bounded byte range', () => {
  const context = {
    ARRAY_BUFFER: 0x8892,
    DYNAMIC_DRAW: 0x88e8,
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    bufferSubData: vi.fn(),
    createBuffer: vi.fn(() => ({})),
    deleteBuffer: vi.fn(),
  };
  const buffer = vtkBufferObject.newInstance();
  buffer.setOpenGLRenderWindow({ getContext: () => context });

  expect(buffer.allocate(16, ObjectType.ARRAY_BUFFER)).toBe(true);
  expect(context.bufferData).toHaveBeenCalledWith(
    context.ARRAY_BUFFER,
    16,
    context.DYNAMIC_DRAW
  );

  const values = new Float32Array([3, 4]);
  expect(buffer.uploadRange(values, ObjectType.ARRAY_BUFFER, 4)).toBe(true);
  expect(context.bufferSubData).toHaveBeenCalledWith(
    context.ARRAY_BUFFER,
    4,
    values
  );
  expect(buffer.uploadRange(values, ObjectType.ARRAY_BUFFER, 12)).toBe(false);
});
