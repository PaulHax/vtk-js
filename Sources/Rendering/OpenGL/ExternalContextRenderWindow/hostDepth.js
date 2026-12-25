import { VtkDataTypes } from 'vtk.js/Sources/Common/Core/DataArray/Constants';
import vtkOpenGLFramebuffer from 'vtk.js/Sources/Rendering/OpenGL/Framebuffer';
import vtkOpenGLTexture from 'vtk.js/Sources/Rendering/OpenGL/Texture';
import vtkVertexArrayObject from 'vtk.js/Sources/Rendering/OpenGL/VertexArrayObject';

// By number of depth bits. WebGL copies depth only between equal formats, and it
// tells the number of bits but not the format.
const DEPTH_FORMATS = {
  16: ['DEPTH_COMPONENT16'],
  24: ['DEPTH24_STENCIL8', 'DEPTH_COMPONENT24'],
  32: ['DEPTH_COMPONENT32F', 'DEPTH32F_STENCIL8'],
};

// One triangle that covers the viewport
const VERTEX_SHADER = `//VTK::System::Dec
void main()
{
  gl_Position = vec4(vec2(gl_VertexID % 2, gl_VertexID / 2) * 4.0 - 1.0, 0.0, 1.0);
}
`;

// The color holds the depth as the mappers write it in a zBufferPass. The second
// output is for the translucent pass: WebGL draws nothing while a color
// attachment is active that the shader does not write.
const FRAGMENT_SHADER = `//VTK::System::Dec
uniform highp sampler2D hostDepth;
//VTK::Output::Dec
void main()
{
  float depth = texelFetch(hostDepth, ivec2(gl_FragCoord.xy), 0).r;
  float iz = floor(depth * 65535.0 + 0.1);
  gl_FragDepth = depth;
  gl_FragData[0] = vec4(floor(iz / 256.0) / 255.0, mod(iz, 256.0) / 255.0, 0.0, 1.0);
  gl_FragData[1] = vec4(0.0);
}
`;

/**
 * A copy of the depth buffer of the host, for the passes that draw into a
 * framebuffer of vtk.js. An area is what getTiledSizeAndOrigin() returns.
 */
export default function createHostDepth(openGLRenderWindow) {
  const framebuffer = vtkOpenGLFramebuffer.newInstance();
  const vertexArray = vtkVertexArrayObject.newInstance();
  // By depth attachment of the host, or by context for its canvas. Null if no
  // format fits or the canvas has no depth
  let hostFormats = new WeakMap();
  let texture = null;
  let textureFormat = null;
  let program = null;

  function allocate(gl, format) {
    const [width, height] = openGLRenderWindow.getSize();
    const size = framebuffer.getSize();
    if (size?.[0] === width && size[1] === height && textureFormat === format) {
      return;
    }
    texture?.delete();
    textureFormat = format;
    texture = vtkOpenGLTexture.newInstance();
    texture.setOpenGLRenderWindow(openGLRenderWindow);
    texture.setInternalFormat(gl[format]);
    texture.create2DFromRaw({
      width,
      height,
      numComps: 1,
      dataType: VtkDataTypes.UNSIGNED_CHAR,
      data: null,
    });
    framebuffer.setOpenGLRenderWindow(openGLRenderWindow);
    framebuffer.saveCurrentBindingsAndBuffers();
    framebuffer.create(width, height);
    framebuffer.bind();
    framebuffer.setDepthBuffer(texture);
    framebuffer.restorePreviousBindingsAndBuffers();
  }

  function copyArea(gl, hostFramebuffer, x0, y0, x1, y1) {
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, framebuffer.getGLFramebuffer());
    gl.disable(gl.SCISSOR_TEST);
    gl.blitFramebuffer(
      ...[x0, y0, x1, y1],
      ...[x0, y0, x1, y1],
      gl.DEPTH_BUFFER_BIT,
      gl.NEAREST
    );
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, hostFramebuffer);
  }

  // Waits for the GPU
  function findFormat(gl, hostFramebuffer) {
    const query = (name) =>
      gl.getFramebufferAttachmentParameter(
        gl.FRAMEBUFFER,
        hostFramebuffer ? gl.DEPTH_ATTACHMENT : gl.DEPTH,
        gl[`FRAMEBUFFER_ATTACHMENT_${name}`]
      );
    if (query('OBJECT_TYPE') === gl.NONE) {
      return null;
    }
    // An error that the host left must not count as one of the copy
    while (gl.getError() !== gl.NO_ERROR);
    const candidates = DEPTH_FORMATS[query('DEPTH_SIZE')] ?? [];
    return (
      candidates.find((format) => {
        allocate(gl, format);
        copyArea(gl, hostFramebuffer, 0, 0, 1, 1);
        return gl.getError() === gl.NO_ERROR;
      }) ?? null
    );
  }

  return {
    // Copies the depth of the bound framebuffer. Returns whether it has one.
    copy({ lowerLeftU, lowerLeftV, usize, vsize }) {
      const gl = openGLRenderWindow.getContext();
      const hostFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING);
      const source = hostFramebuffer
        ? gl.getFramebufferAttachmentParameter(
            gl.FRAMEBUFFER,
            gl.DEPTH_ATTACHMENT,
            gl.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME
          )
        : gl;
      if (!source) {
        return false;
      }
      if (!hostFormats.has(source)) {
        hostFormats.set(source, findFormat(gl, hostFramebuffer));
      }
      const format = hostFormats.get(source);
      if (!format) {
        return false;
      }
      allocate(gl, format);
      copyArea(
        gl,
        hostFramebuffer,
        lowerLeftU,
        lowerLeftV,
        lowerLeftU + usize,
        lowerLeftV + vsize
      );
      return true;
    },

    // Draws the copy into the bound framebuffer, where it is nearer
    draw({ lowerLeftU, lowerLeftV, usize, vsize }, withColor) {
      const gl = openGLRenderWindow.getContext();
      const shaderCache = openGLRenderWindow.getShaderCache();
      program = program
        ? shaderCache.readyShaderProgram(program)
        : shaderCache.readyShaderProgramArray(
            VERTEX_SHADER,
            FRAGMENT_SHADER,
            ''
          );
      if (!program) {
        return;
      }
      texture.activate();
      program.setUniformi('hostDepth', texture.getTextureUnit());
      vertexArray.setOpenGLRenderWindow(openGLRenderWindow);
      vertexArray.bind();
      openGLRenderWindow.disableCullFace();
      gl.viewport(lowerLeftU, lowerLeftV, usize, vsize);
      gl.colorMask(withColor, withColor, withColor, withColor);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.colorMask(true, true, true, true);
      vertexArray.release();
      texture.deactivate();
    },

    release() {
      hostFormats = new WeakMap();
      program = null;
      texture?.delete();
      texture = null;
      framebuffer.releaseGraphicsResources();
      vertexArray.releaseGraphicsResources();
    },
  };
}
