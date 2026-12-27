import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import * as macro from 'vtk.js/Sources/macros';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import { createTrackedRenderView } from 'vtk.js/Sources/Testing/renderTestUtils';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkTexture from 'vtk.js/Sources/Rendering/Core/Texture';
import { allowLogs } from 'vtk.js/Sources/Testing/logging';
import vtkOpenGLTexture from 'vtk.js/Sources/Rendering/OpenGL/Texture';
import {
  Filter,
  Wrap,
} from 'vtk.js/Sources/Rendering/OpenGL/Texture/Constants';
import {
  getCompressedTextureCapabilities,
  getCompressedTextureInternalFormat,
} from 'vtk.js/Sources/Rendering/OpenGL/Texture/compressedFormats';

const ENUMS = {
  TEXTURE_2D: 0x0de1,
  TEXTURE_BINDING_2D: 0x8069,
  TEXTURE_MIN_FILTER: 0x2801,
  TEXTURE_MAG_FILTER: 0x2800,
  TEXTURE_WRAP_S: 0x2802,
  TEXTURE_WRAP_T: 0x2803,
  TEXTURE_WRAP_R: 0x8072,
  TEXTURE_BASE_LEVEL: 0x813c,
  TEXTURE_MAX_LEVEL: 0x813d,
  NEAREST: 0x2600,
  LINEAR: 0x2601,
  NEAREST_MIPMAP_NEAREST: 0x2700,
  NEAREST_MIPMAP_LINEAR: 0x2702,
  LINEAR_MIPMAP_NEAREST: 0x2701,
  LINEAR_MIPMAP_LINEAR: 0x2703,
  CLAMP_TO_EDGE: 0x812f,
  REPEAT: 0x2901,
  MIRRORED_REPEAT: 0x8370,
  RGBA: 0x1908,
  UNSIGNED_BYTE: 0x1401,
  VERSION: 0x1f02,
  COMPRESSED_RGBA8_ETC2_EAC: 0x9278,
  COMPRESSED_SRGB8_ALPHA8_ETC2_EAC: 0x9279,
};

const EXTENSIONS = {
  WEBGL_compressed_texture_astc: {
    COMPRESSED_RGBA_ASTC_4x4_KHR: 0x93b0,
    COMPRESSED_SRGB8_ALPHA8_ASTC_4x4_KHR: 0x93d0,
  },
  EXT_texture_compression_bptc: {
    COMPRESSED_RGBA_BPTC_UNORM_EXT: 0x8e8c,
    COMPRESSED_SRGB_ALPHA_BPTC_UNORM_EXT: 0x8e8d,
  },
  WEBGL_compressed_texture_s3tc: {
    COMPRESSED_RGBA_S3TC_DXT5_EXT: 0x83f3,
  },
  WEBGL_compressed_texture_s3tc_srgb: {
    COMPRESSED_SRGB_ALPHA_S3TC_DXT5_EXT: 0x8c4f,
  },
  WEBGL_compressed_texture_etc: {
    COMPRESSED_RGBA8_ETC2_EAC: 0x9278,
    COMPRESSED_SRGB8_ALPHA8_ETC2_EAC: 0x9279,
  },
};

function makeContext({ extensions = EXTENSIONS, webgl2 = true } = {}) {
  let nextTexture = 0;
  const gl = {
    ...ENUMS,
    getParameter: vi.fn((parameter) =>
      parameter === ENUMS.VERSION
        ? webgl2
          ? 'WebGL 2.0 fake'
          : 'WebGL 1.0 fake'
        : null
    ),
    getExtension: vi.fn((name) => extensions[name] ?? null),
    createTexture: vi.fn(() => ({ id: ++nextTexture })),
    deleteTexture: vi.fn(),
    bindTexture: vi.fn(),
    compressedTexImage2D: vi.fn(),
    texParameteri: vi.fn(),
    pixelStorei: vi.fn(),
    texImage2D: vi.fn(),
    texStorage2D: vi.fn(),
    texSubImage2D: vi.fn(),
    generateMipmap: vi.fn(),
    getIntegerv: vi.fn(),
  };
  return gl;
}

function makeRenderWindow(context) {
  let currentContext = context;
  return {
    getContext: () => currentContext,
    isDeleted: () => false,
    setContext: (nextContext) => {
      currentContext = nextContext;
    },
    activateTexture: vi.fn(),
    deactivateTexture: vi.fn(),
    getDefaultTextureInternalFormat: vi.fn(() => 0x8058),
    getDefaultTextureByteSize: vi.fn(() => 1),
    getGLInformations: vi.fn(() => ({ RENDERER: { value: 'fake' } })),
  };
}

const makePayload = (format = 'astc-4x4', srgb = true, seed = 1) => ({
  format,
  width: 4,
  height: 4,
  srgb,
  levels: [
    { width: 4, height: 4, data: new Uint8Array(16).fill(seed) },
    { width: 2, height: 2, data: new Uint8Array(16).fill(seed + 1) },
    { width: 1, height: 1, data: new Uint8Array(16).fill(seed + 2) },
  ],
});

describe('compressed texture capabilities', () => {
  it('discovers canonical formats in stable order without exposing enums', () => {
    const all = getCompressedTextureCapabilities(makeContext());
    expect(all).toEqual({
      capabilityKey: 'compressed-texture-v1:astc-4x4,bc7,etc2-rgba8,s3tc-dxt5',
      compressedFormats: ['astc-4x4', 'bc7', 'etc2-rgba8', 's3tc-dxt5'],
    });
    expect(JSON.stringify(all)).not.toMatch(/377|378|359|33779|enum/i);

    const reversed = Object.fromEntries(Object.entries(EXTENSIONS).reverse());
    expect(
      getCompressedTextureCapabilities(makeContext({ extensions: reversed }))
    ).toEqual(all);
  });

  it('reaches ETC2 only through its extension, enums alone are not enough', () => {
    // A WebGL2 context never exposes usable ETC2 enums before the extension is
    // requested, so the extension request is the only valid probe.
    const enumsWithoutExtension = makeContext({
      extensions: {},
      webgl2: true,
    });
    expect(getCompressedTextureCapabilities(enumsWithoutExtension)).toEqual({
      capabilityKey: 'compressed-texture-v1:rgba',
      compressedFormats: [],
    });
    expect(enumsWithoutExtension.getExtension).toHaveBeenCalledWith(
      'WEBGL_compressed_texture_etc'
    );

    const etcOnly = {
      WEBGL_compressed_texture_etc: EXTENSIONS.WEBGL_compressed_texture_etc,
    };
    [true, false].forEach((webgl2) => {
      const context = makeContext({ extensions: etcOnly, webgl2 });
      expect(
        getCompressedTextureCapabilities(context).compressedFormats
      ).toEqual(['etc2-rgba8']);
      expect(
        getCompressedTextureInternalFormat(context, 'etc2-rgba8', false)
      ).toBe(0x9278);
    });
  });

  it('registers each S3TC variant from its own independent extension', () => {
    const linearOnly = {
      WEBGL_compressed_texture_s3tc: EXTENSIONS.WEBGL_compressed_texture_s3tc,
    };
    const linearContext = makeContext({ extensions: linearOnly });
    expect(
      getCompressedTextureCapabilities(linearContext).compressedFormats
    ).toContain('s3tc-dxt5');
    expect(
      getCompressedTextureInternalFormat(linearContext, 's3tc-dxt5', false)
    ).toBe(0x83f3);
    expect(
      getCompressedTextureInternalFormat(linearContext, 's3tc-dxt5', true)
    ).toBeUndefined();

    const srgbOnly = {
      WEBGL_compressed_texture_s3tc_srgb:
        EXTENSIONS.WEBGL_compressed_texture_s3tc_srgb,
    };
    const srgbContext = makeContext({ extensions: srgbOnly });
    expect(
      getCompressedTextureCapabilities(srgbContext).compressedFormats
    ).toContain('s3tc-dxt5');
    expect(
      getCompressedTextureInternalFormat(srgbContext, 's3tc-dxt5', true)
    ).toBe(0x8c4f);
    expect(
      getCompressedTextureInternalFormat(srgbContext, 's3tc-dxt5', false)
    ).toBeUndefined();
  });

  it.each([
    ['astc-4x4', false, 0x93b0],
    ['astc-4x4', true, 0x93d0],
    ['bc7', false, 0x8e8c],
    ['bc7', true, 0x8e8d],
    ['etc2-rgba8', false, 0x9278],
    ['etc2-rgba8', true, 0x9279],
    ['s3tc-dxt5', false, 0x83f3],
    ['s3tc-dxt5', true, 0x8c4f],
  ])('maps %s srgb=%s to its live-context enum', (format, srgb, expected) => {
    expect(
      getCompressedTextureInternalFormat(makeContext(), format, srgb)
    ).toBe(expected);
  });
});

describe('vtkOpenGLTexture compressed uploads', () => {
  let context;
  let renderWindow;
  let openGLTexture;

  beforeEach(() => {
    context = makeContext();
    renderWindow = makeRenderWindow(context);
    openGLTexture = vtkOpenGLTexture.newInstance();
    openGLTexture.setOpenGLRenderWindow(renderWindow);
  });

  it('fails closed before allocation when the requested variant is unsupported', () => {
    const unsupportedContext = makeContext({ extensions: {}, webgl2: false });
    const texture = vtkOpenGLTexture.newInstance();
    texture.setOpenGLRenderWindow(makeRenderWindow(unsupportedContext));

    allowLogs('error', /Unsupported compressed texture format: bc7/);
    allowLogs('error', /srgb must be a boolean/);
    expect(texture.create2DFromCompressed(makePayload('bc7'))).toBe(false);
    expect(unsupportedContext.createTexture).not.toHaveBeenCalled();
    expect(unsupportedContext.compressedTexImage2D).not.toHaveBeenCalled();
    expect(texture.getHandle()).toBe(0);

    expect(
      texture.create2DFromCompressed({ ...makePayload(), srgb: 'yes' })
    ).toBe(false);
    expect(unsupportedContext.createTexture).not.toHaveBeenCalled();
  });

  it.each([
    ['astc-4x4', true],
    ['bc7', false],
    ['etc2-rgba8', true],
    ['s3tc-dxt5', false],
  ])('takes a %s base level of partial blocks: %s', (format, taken) => {
    const reported = vi.fn();
    macro.setLoggerFunction('error', reported);
    onTestFinished(() => macro.setLoggerFunction('error', console.error));
    const payload = {
      format,
      width: 8,
      height: 6,
      srgb: false,
      levels: [{ width: 8, height: 6, data: new Uint8Array(64) }],
    };
    expect(openGLTexture.create2DFromCompressed(payload)).toBe(taken);
    expect(context.compressedTexImage2D).toHaveBeenCalledTimes(taken ? 1 : 0);
    expect(reported).toHaveBeenCalledTimes(taken ? 0 : 1);
  });

  it('maps the exact independent sampler including mirrored repeat', () => {
    const renderable = vtkTexture.newInstance();
    renderable.setSampler({
      magFilter: 'nearest',
      minFilter: 'linear-mipmap-nearest',
      wrapS: 'repeat',
      wrapT: 'mirrored-repeat',
    });
    renderable.setCompressedData(makePayload());
    openGLTexture.setRenderable(renderable);
    openGLTexture.render(renderWindow);

    expect(openGLTexture.getMinificationFilter()).toBe(
      Filter.LINEAR_MIPMAP_NEAREST
    );
    expect(openGLTexture.getMagnificationFilter()).toBe(Filter.NEAREST);
    expect(openGLTexture.getWrapS()).toBe(Wrap.REPEAT);
    expect(openGLTexture.getWrapT()).toBe(Wrap.MIRRORED_REPEAT);
  });

  it('reads the compressed mips once, without a copy, on steady renders', () => {
    const renderable = vtkTexture.newInstance();
    renderable.setCompressedData(makePayload());
    let getterCalls = 0;
    const countedRenderable = {
      getCompressedDataByReference: () => {
        getterCalls += 1;
        return renderable.getCompressedDataByReference();
      },
      hasCompressedData: renderable.hasCompressedData,
      isCompressedDataComplete: renderable.isCompressedDataComplete,
      getInterpolate: renderable.getInterpolate,
      getRepeat: renderable.getRepeat,
      getInputData: renderable.getInputData,
      getImage: renderable.getImage,
      getImageBitmap: renderable.getImageBitmap,
      getCanvas: renderable.getCanvas,
      getJsImageData: renderable.getJsImageData,
      getMTime: renderable.getMTime,
    };
    openGLTexture.setRenderable(countedRenderable);

    openGLTexture.render(renderWindow);
    openGLTexture.render(renderWindow);
    openGLTexture.render(renderWindow);

    expect(getterCalls).toBe(1);
    expect(context.compressedTexImage2D).toHaveBeenCalledTimes(3);
    renderable.getCompressedDataByReference().levels.forEach((level, index) => {
      expect(context.compressedTexImage2D.mock.calls[index].at(-1)).toBe(
        level.data
      );
    });
  });

  it('rebuilds on context change and fails closed on an unsupported new context', () => {
    const renderable = vtkTexture.newInstance();
    renderable.setCompressedData(makePayload('astc-4x4'));
    openGLTexture.setRenderable(renderable);
    openGLTexture.render(renderWindow);
    const firstHandle = openGLTexture.getHandle();

    const secondContext = makeContext();
    const secondWindow = makeRenderWindow(secondContext);
    openGLTexture.render(secondWindow);
    expect(context.deleteTexture).toHaveBeenCalledWith(firstHandle);
    expect(secondContext.compressedTexImage2D).toHaveBeenCalledTimes(3);

    const thirdContext = makeContext({ extensions: {}, webgl2: false });
    const thirdWindow = makeRenderWindow(thirdContext);
    const secondHandle = openGLTexture.getHandle();
    allowLogs('error', /Unsupported compressed texture format: astc-4x4/);
    openGLTexture.render(thirdWindow);
    expect(secondContext.deleteTexture).toHaveBeenCalledWith(secondHandle);
    expect(thirdContext.createTexture).not.toHaveBeenCalled();
    expect(openGLTexture.getHandle()).toBe(0);
    expect(openGLTexture.getAllocatedGPUMemoryInBytes()).toBe(0);
  });

  it('rebuilds when a render window replaces its context in place', () => {
    const renderable = vtkTexture.newInstance();
    renderable.setCompressedData(makePayload('etc2-rgba8'));
    openGLTexture.setRenderable(renderable);
    openGLTexture.render(renderWindow);
    const firstHandle = openGLTexture.getHandle();

    const replacementContext = makeContext();
    renderWindow.setContext(replacementContext);
    openGLTexture.render(renderWindow);

    expect(context.deleteTexture).toHaveBeenCalledWith(firstHandle);
    expect(replacementContext.compressedTexImage2D).toHaveBeenCalledTimes(3);
    expect(openGLTexture.getHandle()).not.toBe(firstHandle);
  });

  it('attempts an undecodable payload once per context, not once per render', () => {
    // A format the context cannot decode leaves no handle behind. Without a
    // latch, the enclosing "no handle yet" rebuild condition is true again on
    // the next render, so every frame probes the formats of the context and
    // reports the same failure again.
    const etcOnly = makeContext({
      extensions: {
        WEBGL_compressed_texture_etc: EXTENSIONS.WEBGL_compressed_texture_etc,
      },
    });
    const etcRenderWindow = makeRenderWindow(etcOnly);
    const texture = vtkOpenGLTexture.newInstance();
    texture.setOpenGLRenderWindow(etcRenderWindow);
    const renderable = vtkTexture.newInstance();
    renderable.setCompressedData(makePayload('bc7', false));
    // Each attempt reads the payload. The methods are frozen on the
    // renderable, so count through a delegating stand-in rather than a spy.
    let payloadReads = 0;
    const countingRenderable = {};
    Object.getOwnPropertyNames(renderable)
      .filter((name) => typeof renderable[name] === 'function')
      .forEach((name) => {
        countingRenderable[name] = renderable[name];
      });
    countingRenderable.getCompressedDataByReference = () => {
      payloadReads += 1;
      return renderable.getCompressedDataByReference();
    };
    texture.setRenderable(countingRenderable);
    // vtkErrorMacro captures its logger at module load, so hook the logger
    // rather than spying on console.
    const reported = vi.fn();
    macro.setLoggerFunction('error', reported);

    texture.render(etcRenderWindow);
    texture.render(etcRenderWindow);
    texture.render(etcRenderWindow);

    expect(payloadReads).toBe(1);
    expect(texture.getHandle()).toBe(0);
    expect(etcOnly.compressedTexImage2D).not.toHaveBeenCalled();
    expect(reported).toHaveBeenCalledTimes(1);

    // A payload the context can decode still uploads: the latch is scoped to
    // the payload that failed, not to the texture.
    renderable.setCompressedData(makePayload('etc2-rgba8', false));
    texture.render(etcRenderWindow);

    expect(payloadReads).toBe(2);
    expect(etcOnly.compressedTexImage2D).toHaveBeenCalledTimes(3);
    expect(texture.getHandle()).not.toBe(0);
    macro.setLoggerFunction('error', null);
  });

  it('uploads the older payload of another texture after a failed one', () => {
    const etcOnly = makeContext({
      extensions: {
        WEBGL_compressed_texture_etc: EXTENSIONS.WEBGL_compressed_texture_etc,
      },
    });
    const etcRenderWindow = makeRenderWindow(etcOnly);
    openGLTexture.setOpenGLRenderWindow(etcRenderWindow);
    macro.setLoggerFunction('error', () => {});
    onTestFinished(() => macro.setLoggerFunction('error', console.error));
    const [decodable, undecodable] = ['etc2-rgba8', 'bc7'].map((format) => {
      const renderable = vtkTexture.newInstance();
      renderable.setCompressedData(makePayload(format));
      return renderable;
    });

    openGLTexture.setRenderable(undecodable);
    openGLTexture.render(etcRenderWindow);
    expect(openGLTexture.getHandle()).toBe(0);

    openGLTexture.releaseGraphicsResources(etcRenderWindow);
    openGLTexture.setRenderable(decodable);
    openGLTexture.render(etcRenderWindow);
    expect(openGLTexture.getHandle()).not.toBe(0);
    expect(etcOnly.compressedTexImage2D).toHaveBeenCalledTimes(3);
  });

  it('re-sends sampler state without re-uploading the compressed payload', () => {
    const renderable = vtkTexture.newInstance();
    renderable.setCompressedData(makePayload());
    openGLTexture.setRenderable(renderable);
    openGLTexture.render(renderWindow);

    const uploadedHandle = openGLTexture.getHandle();
    expect(context.compressedTexImage2D).toHaveBeenCalledTimes(3);
    context.texParameteri.mockClear();

    // Sampler state shares the renderable's mtime with the payload, so a
    // filter change must not be mistaken for new mip bytes.
    renderable.setSampler({
      minFilter: 'nearest',
      magFilter: 'nearest',
      wrapS: 'clamp-to-edge',
      wrapT: 'clamp-to-edge',
    });
    openGLTexture.render(renderWindow);

    expect(context.compressedTexImage2D).toHaveBeenCalledTimes(3);
    expect(context.deleteTexture).not.toHaveBeenCalled();
    expect(openGLTexture.getHandle()).toBe(uploadedHandle);
    expect(context.texParameteri).toHaveBeenCalledWith(
      context.TEXTURE_2D,
      context.TEXTURE_MIN_FILTER,
      context.NEAREST
    );
  });
});

// Blocks of 4x4 pixels, encoded by hand: all red, and two red rows before two
// rows in a blue of about half intensity
const BLOCKS = {
  'astc-4x4': {
    red: '42 00 01 fe 01 00 0a 01 00 00 00 00 ff ff ff ff',
    redAndBlue: '42 00 01 fe 01 00 0a 01 00 00 00 00 00 00 ff ff',
  },
  bc7: {
    red: 'c0 3f 00 00 00 08 ff ff 01 00 00 00 00 00 00 00',
    redAndBlue: 'c0 3f 00 00 00 08 ff ff 01 00 00 00 ff ff ff ff',
  },
  'etc2-rgba8': {
    red: 'ff 10 92 49 24 92 49 24 ff 00 00 01 00 00 00 00',
    redAndBlue: 'ff 10 92 49 24 92 49 24 f0 00 08 01 cc cc 00 00',
  },
  's3tc-dxt5': {
    red: 'ff ff 00 00 00 00 00 00 00 f8 10 00 00 00 00 00',
    redAndBlue: 'ff ff 00 00 00 00 00 00 00 f8 10 00 00 00 55 55',
  },
};
const VARIANTS = Object.keys(BLOCKS).flatMap((format) => [
  [format, false],
  [format, true],
]);

// Levels of 8x4, 4x2, 2x1 and 1x1 pixels. Only the first one has blue pixels.
function createChain(format, srgb) {
  const { red, redAndBlue } = BLOCKS[format];
  const levels = [[redAndBlue, red], [red], [red], [red]].map(
    (blocks, index) => ({
      width: 8 >> index,
      height: Math.max(1, 4 >> index),
      data: Uint8Array.from(blocks.join(' ').split(' '), (byte) =>
        parseInt(byte, 16)
      ),
    })
  );
  return { format, srgb, width: 8, height: 4, levels };
}

const MIPMAP_SAMPLER = {
  magFilter: 'linear',
  minFilter: 'linear-mipmap-linear',
  wrapS: 'repeat',
  wrapT: 'repeat',
};

const COLORS = {
  R: [255, 0, 0],
  B: [0, 0, 133],
  // The same blue, decoded from sRGB
  b: [0, 0, 60],
  // Red and full blue in equal parts
  P: [128, 0, 128],
};
const nameColor = (pixel) =>
  Object.keys(COLORS).find((name) =>
    COLORS[name].every((value, i) => Math.abs(pixel[i] - value) <= 3)
  ) ?? '?';

// Fills the view with the texture, as often as `repeats` in each direction.
// draw() returns the colors of evenly spread pixels, in rows from the bottom of
// the view, where a texture has its first row.
function createTexturedSquare(gc, texture, repeats = 1) {
  const { tracker, renderer, renderWindow, view } = createTrackedRenderView(gc);
  const plane = gc.registerResource(vtkPlaneSource.newInstance());
  const square = plane.getOutputData();
  const tcoords = square.getPointData().getTCoords();
  tcoords.setData(tcoords.getData().map((value) => value * repeats));
  const mapper = gc.registerResource(vtkMapper.newInstance());
  mapper.setInputData(square);
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  actor.addTexture(texture);
  renderer.addActor(actor);
  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  renderer.resetCamera();
  camera.setParallelScale(0.5);

  const gl = view.getContext();
  const [width, height] = view.getSize();
  const centers = (count, size) =>
    Array.from({ length: count }, (_, i) =>
      Math.floor(((i + 0.5) / count) * size)
    );
  const draw = (columns = width, rows = height) => {
    renderWindow.render();
    const pixels = new Uint8Array(4 * width * height);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    expect(gl.getError()).toBe(gl.NO_ERROR);
    return centers(rows, height).map((y) =>
      centers(columns, width)
        .map((x) => nameColor(pixels.subarray(4 * (y * width + x))))
        .join('')
    );
  };
  const supports = (format, srgb) =>
    !!getCompressedTextureInternalFormat(gl, format, srgb);
  return { draw, supports, tracker, view };
}

describe('compressed textures on a real context', () => {
  it.skipIf(__VTK_TEST_NO_WEBGL__).for(VARIANTS)(
    'draws the levels of %s (srgb: %s)',
    ([format, srgb], { skip }) => {
      const gc = testUtils.createGarbageCollector();
      onTestFinished(() => gc.releaseResources());
      const texture = gc.registerResource(vtkTexture.newInstance());
      const { draw, supports, view } = createTexturedSquare(gc, texture);
      if (!supports(format, srgb)) skip();

      const chain = createChain(format, srgb);
      const blue = srgb ? 'b' : 'B';
      texture.setCompressedData(chain);
      expect(draw(8, 4)).toEqual([
        'RRRRRRRR',
        'RRRRRRRR',
        `${blue.repeat(4)}RRRR`,
        `${blue.repeat(4)}RRRR`,
      ]);
      expect(view.getViewNodeFor(texture).getAllocatedGPUMemoryInBytes()).toBe(
        80
      );

      // Each repeat is about three pixels wide, so a mipmap filter takes the
      // red levels. A chain that stops early is drawn from its first level.
      const start = { ...chain, levels: chain.levels.slice(0, 2) };
      const { draw: drawTiles } = createTexturedSquare(gc, texture, 64);
      texture.setInterpolate(true);
      texture.setRepeat(true);
      [null, MIPMAP_SAMPLER].forEach((sampler) => {
        texture.setSampler(sampler);
        texture.setCompressedData(chain);
        expect(new Set(drawTiles().join(''))).toEqual(new Set('R'));
        texture.setCompressedData(start);
        expect(drawTiles().join('')).toContain(blue);
      });
    }
  );

  it
    .skipIf(__VTK_TEST_NO_WEBGL__)
    .for(['releaseGraphicsResources', 'destroyTexture'])(
    'draws the levels that an application chose after %s()',
    (release, { skip }) => {
      const gc = testUtils.createGarbageCollector();
      onTestFinished(() => gc.releaseResources());
      const { view } = createTrackedRenderView(gc);
      const gl = view.getContext();
      // Browsers may report the levels of immutable storage clamped to those it
      // has, so the texture is resizable.
      const texture = gc.registerResource(
        vtkOpenGLTexture.newInstance({
          baseLevel: 1,
          maxLevel: 2,
          resizable: true,
        })
      );
      texture.setOpenGLRenderWindow(view);
      const getLevels = () => {
        texture.activate();
        texture.sendParameters();
        const levels = [gl.TEXTURE_BASE_LEVEL, gl.TEXTURE_MAX_LEVEL].map(
          (name) => gl.getTexParameter(gl.TEXTURE_2D, name)
        );
        texture.deactivate();
        return levels;
      };
      const upload = () =>
        texture.create2DFromRaw({
          width: 8,
          height: 8,
          numComps: 4,
          dataType: 'Uint8Array',
          data: new Uint8Array(256),
        });

      upload();
      expect(getLevels()).toEqual([1, 2]);
      texture[release]();
      upload();
      expect(getLevels()).toEqual([1, 2]);

      const variant = VARIANTS.find((candidate) =>
        getCompressedTextureInternalFormat(gl, ...candidate)
      );
      if (!variant) skip();
      texture.create2DFromCompressed(createChain(...variant));
      texture.create2DFromCompressed(createChain(...variant));
      expect(getLevels()).toEqual([0, 3]);
      texture[release]();
      upload();
      expect(getLevels()).toEqual([1, 2]);
    }
  );

  it.skipIf(__VTK_TEST_NO_WEBGL__).for([false, true])(
    'leaves nothing of a compressed texture behind when its source changes (resizable: %s)',
    (resizable, { skip }) => {
      const gc = testUtils.createGarbageCollector();
      onTestFinished(() => gc.releaseResources());
      const texture = gc.registerResource(
        vtkTexture.newInstance({ resizable })
      );
      texture.setSampler(MIPMAP_SAMPLER);
      const { draw, supports, tracker } = createTexturedSquare(gc, texture, 64);
      const variant = VARIANTS.find((candidate) => supports(...candidate));
      if (!variant) skip();

      const chain = createChain(...variant);
      texture.setCompressedData(chain);
      expect(new Set(draw().join(''))).toEqual(new Set('R'));
      const objects = tracker.count();

      texture.setCompressedData({ ...chain, levels: chain.levels.slice(0, 1) });
      expect(draw().join('')).toContain(variant[1] ? 'b' : 'B');
      expect(tracker.count()).toBe(objects);

      // Red and blue pixels in turn, which the mip levels of the image mix
      const pixels = Array.from({ length: 64 }, (_, i) =>
        (i + (i >> 3)) % 2 ? [255, 0, 0, 255] : [0, 0, 255, 255]
      );
      texture.setJsImageData(
        new ImageData(Uint8ClampedArray.from(pixels.flat()), 8, 8)
      );
      expect(new Set(draw().join(''))).toEqual(new Set('P'));
      expect(tracker.count()).toBe(objects);
    }
  );
});
