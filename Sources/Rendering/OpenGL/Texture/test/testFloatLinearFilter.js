import { expect, it, onTestFinished } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import { createTrackedRenderView } from 'vtk.js/Sources/Testing/renderTestUtils';
import vtkOpenGLTexture from 'vtk.js/Sources/Rendering/OpenGL/Texture';

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, `#version 300 es\n${source}`);
  gl.compileShader(shader);
  return shader;
}

// Red value at the center of the bound 2D texture, drawn into one pixel
function sampleCenter(gl) {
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
      uniform highp sampler2D image;
      out vec4 color;
      void main() {
        color = vec4(texture(image, vec2(0.5)).r, 0.0, 0.0, 1.0);
      }`
    )
  );
  gl.linkProgram(program);
  const renderbuffer = gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER, renderbuffer);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, 1, 1);
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
  gl.framebufferRenderbuffer(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.RENDERBUFFER,
    renderbuffer
  );
  gl.viewport(0, 0, 1, 1);
  gl.disable(gl.BLEND);
  gl.disable(gl.DEPTH_TEST);
  gl.useProgram(program);
  gl.drawArrays(gl.POINTS, 0, 1);
  const pixel = new Uint8Array(4);
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  expect(gl.getError()).toBe(gl.NO_ERROR);
  return pixel[0];
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'filters a float texture when the filter is set with WebGL',
  () => {
    const gc = testUtils.createGarbageCollector();
    onTestFinished(() => gc.releaseResources());
    const { view } = createTrackedRenderView(gc);
    const gl = view.getContext();
    const texture = gc.registerResource(vtkOpenGLTexture.newInstance());
    texture.setOpenGLRenderWindow(view);
    texture.create2DFromRaw({
      width: 2,
      height: 2,
      numComps: 1,
      dataType: 'Float32Array',
      data: new Float32Array(4).fill(0.8),
    });
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture.getHandle());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const value = sampleCenter(gl);
    // Asked last, because asking enables the extension
    const isSupported = !!gl.getExtension('OES_texture_float_linear');
    expect(value).toBe(isSupported ? 204 : 0);
  }
);
