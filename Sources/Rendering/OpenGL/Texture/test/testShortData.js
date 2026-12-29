import { expect, it, onTestFinished } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import { createTrackedRenderView } from 'vtk.js/Sources/Testing/renderTestUtils';
import vtkOpenGLTexture from 'vtk.js/Sources/Rendering/OpenGL/Texture';

it.skipIf(__VTK_TEST_NO_WEBGL__).each([
  { ArrayType: Int32Array, texelType: 'float' },
  { ArrayType: Int32Array, texelType: 'byte' },
  { ArrayType: Float32Array, texelType: 'byte' },
])(
  'leaves the rest of the texture zero when a $ArrayType.name converted to $texelType texels is too short',
  ({ ArrayType, texelType }) => {
    const gc = testUtils.createGarbageCollector();
    onTestFinished(() => gc.releaseResources());
    const { view } = createTrackedRenderView(gc);
    const gl = view.getContext();
    // Needed to read float texels back
    gl.getExtension('EXT_color_buffer_float');
    const texture = gc.registerResource(vtkOpenGLTexture.newInstance());
    texture.setOpenGLRenderWindow(view);
    const isByte = texelType === 'byte';
    if (isByte) {
      texture.setOpenGLDataType(gl.UNSIGNED_BYTE);
      texture.setInternalFormat(gl.R8);
    }
    texture.create3DFromRaw({
      width: 1,
      height: 1,
      depth: 4,
      numComps: 1,
      dataType: ArrayType.name,
      data: ArrayType.from([10, 20]),
    });

    gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
    const texels = [0, 1, 2, 3].map((z) => {
      gl.framebufferTextureLayer(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        texture.getHandle(),
        0,
        z
      );
      const rgba = isByte ? new Uint8Array(4) : new Float32Array(4);
      const type = isByte ? gl.UNSIGNED_BYTE : gl.FLOAT;
      gl.readPixels(0, 0, 1, 1, gl.RGBA, type, rgba);
      return rgba[0];
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(texels).toEqual([10, 20, 0, 0]);
  }
);
