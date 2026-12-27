import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { allowLogs } from 'vtk.js/Sources/Testing/logging';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import { createTrackedRenderView } from 'vtk.js/Sources/Testing/renderTestUtils';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkOpenGLTexture from 'vtk.js/Sources/Rendering/OpenGL/Texture';
import { Filter } from 'vtk.js/Sources/Rendering/OpenGL/Texture/Constants';

// Textures that an application makes and draws with WebGL code of its own.

function createView() {
  const gc = testUtils.createGarbageCollector();
  onTestFinished(() => gc.releaseResources());
  const { view } = createTrackedRenderView(gc);
  const createTexture = (initialValues) => {
    const texture = gc.registerResource(
      vtkOpenGLTexture.newInstance(initialValues)
    );
    texture.setOpenGLRenderWindow(view);
    return texture;
  };
  return { gl: view.getContext(), createTexture };
}

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, `#version 300 es\n${source}`);
  gl.compileShader(shader);
  return shader;
}

// Red value of the texture at a place, drawn into one pixel
function sample(gl, target, handle, at) {
  const is3D = target === gl.TEXTURE_3D;
  const program = gl.createProgram();
  gl.attachShader(
    program,
    compile(
      gl,
      gl.VERTEX_SHADER,
      'void main() { gl_Position = vec4(0.0, 0.0, 0.0, 1.0); gl_PointSize = 1.0; }'
    )
  );
  gl.attachShader(
    program,
    compile(
      gl,
      gl.FRAGMENT_SHADER,
      `precision highp float;
      uniform highp ${is3D ? 'sampler3D' : 'sampler2D'} image;
      uniform vec3 at;
      out vec4 color;
      void main() {
        color = vec4(texture(image, ${is3D ? 'at' : 'at.xy'}).r, 0.0, 0.0, 1.0);
      }`
    )
  );
  gl.linkProgram(program);
  const pixelTexture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, pixelTexture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 1, 1);
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    pixelTexture,
    0
  );
  gl.viewport(0, 0, 1, 1);
  gl.disable(gl.BLEND);
  gl.disable(gl.DEPTH_TEST);
  gl.useProgram(program);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(target, handle);
  gl.uniform1i(gl.getUniformLocation(program, 'image'), 0);
  gl.uniform3f(gl.getUniformLocation(program, 'at'), ...at);
  gl.drawArrays(gl.POINTS, 0, 1);
  const pixel = new Uint8Array(4);
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return pixel[0];
}

// Many phones cannot filter 32 bit floats
function forbidFloatFiltering() {
  const { getExtension } = WebGL2RenderingContext.prototype;
  vi.spyOn(WebGL2RenderingContext.prototype, 'getExtension').mockImplementation(
    function getOther(name) {
      return name === 'OES_texture_float_linear'
        ? null
        : getExtension.call(this, name);
    }
  );
  onTestFinished(() => vi.restoreAllMocks());
}

describe.skipIf(__VTK_TEST_NO_WEBGL__)('textures of an application', () => {
  it('filters float data when the filter is set after the upload', () => {
    forbidFloatFiltering();

    const { gl, createTexture } = createView();
    const texture = createTexture();
    texture.resetFormatAndType();
    texture.create3DFilterableFromDataArray({
      width: 2,
      height: 2,
      depth: 2,
      dataArray: vtkDataArray.newInstance({
        values: Float32Array.from([0, 0.8, 0, 0.8, 0, 0.8, 0, 0.8]),
      }),
    });
    texture.setMinificationFilter(Filter.LINEAR);
    texture.setMagnificationFilter(Filter.LINEAR);
    texture.activate();
    const value = sample(
      gl,
      gl.TEXTURE_3D,
      texture.getHandle(),
      [0.5, 0.5, 0.5]
    );
    expect(value).toBe(102);
  });

  // The larger numbers do not fit in a half float
  it.each([
    [
      'bytes after floats',
      [
        [Float32Array, 1e5],
        [Uint8Array, 204],
      ],
      102,
    ],
    [
      'floats after bytes',
      [
        [Uint8Array, 204],
        [Float32Array, 1e5],
      ],
      255,
    ],
  ])('filters %s in a resizable 3D texture', (_, uploads, expected) => {
    forbidFloatFiltering();
    allowLogs('warn', /cannot filter the texture format/, 1);
    const { gl, createTexture } = createView();
    const texture = createTexture({ resizable: true });
    texture.setMinificationFilter(Filter.LINEAR);
    texture.setMagnificationFilter(Filter.LINEAR);
    uploads.forEach(([TypedArray, value]) => {
      texture.resetFormatAndType();
      texture.create3DFilterableFromDataArray({
        width: 2,
        height: 2,
        depth: 2,
        dataArray: vtkDataArray.newInstance({
          values: TypedArray.from({ length: 8 }, (__, i) => (i % 2) * value),
        }),
      });
    });
    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(
      sample(gl, gl.TEXTURE_3D, texture.getHandle(), [0.5, 0.5, 0.5])
    ).toBe(expected);
  });

  it('filters bytes after floats in a resizable 2D texture', () => {
    forbidFloatFiltering();
    allowLogs('warn', /cannot filter the texture format/, 1);
    const { gl, createTexture } = createView();
    const texture = createTexture({ resizable: true });
    texture.setMinificationFilter(Filter.LINEAR);
    texture.setMagnificationFilter(Filter.LINEAR);
    [
      [Float32Array, 1e5],
      [Uint8Array, 204],
    ].forEach(([TypedArray, value]) => {
      texture.resetFormatAndType();
      texture.create2DFilterableFromDataArray({
        width: 2,
        height: 2,
        dataArray: vtkDataArray.newInstance({
          values: TypedArray.from([0, value, 0, value]),
        }),
      });
    });
    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(sample(gl, gl.TEXTURE_2D, texture.getHandle(), [0.5, 0.5, 0])).toBe(
      102
    );
  });

  it('keeps the handle of a resizable 3D texture that grows', () => {
    const { gl, createTexture } = createView();
    const texture = createTexture({ resizable: true });
    const upload = (size, value) =>
      texture.create3DFromRaw({
        width: size,
        height: size,
        depth: size,
        numComps: 1,
        dataType: 'Uint8Array',
        data: new Uint8Array(size ** 3).fill(value),
      });
    upload(4, 50);
    const handle = texture.getHandle();
    upload(8, 200);
    expect(sample(gl, gl.TEXTURE_3D, handle, [0.5, 0.5, 0.5])).toBe(200);
  });

  it('filters a float texture when the filter is set with WebGL', () => {
    const { gl, createTexture } = createView();
    const texture = createTexture();
    texture.create2DFromRaw({
      width: 2,
      height: 2,
      numComps: 1,
      dataType: 'Float32Array',
      data: new Float32Array(4).fill(0.8),
    });
    // Not vtk.js asks whether the device filters floats, but this test
    const isSupported = document
      .createElement('canvas')
      .getContext('webgl2')
      .getExtension('OES_texture_float_linear');
    gl.bindTexture(gl.TEXTURE_2D, texture.getHandle());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    expect(sample(gl, gl.TEXTURE_2D, texture.getHandle(), [0.5, 0.5, 0])).toBe(
      isSupported ? 204 : 0
    );
  });

  it('draws the data it has when converted data is too short', () => {
    const { gl, createTexture } = createView();
    const texture = createTexture();
    texture.create3DFromRaw({
      width: 4,
      height: 4,
      depth: 4,
      numComps: 1,
      dataType: 'Int32Array',
      data: new Int32Array(32).fill(1),
    });
    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(
      sample(gl, gl.TEXTURE_3D, texture.getHandle(), [0.5, 0.5, 0.2])
    ).toBe(255);
  });
});
