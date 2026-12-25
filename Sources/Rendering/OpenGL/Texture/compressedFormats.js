// The extension and the constant of each format, in canonical order. ETC2 is a
// core WebGL2 format, but a context knows neither its constants nor the format
// before the extension is requested. The two S3TC variants come from extensions
// that are independent of each other.
const FORMATS = {
  'astc-4x4': {
    linear: ['WEBGL_compressed_texture_astc', 'COMPRESSED_RGBA_ASTC_4x4_KHR'],
    srgb: [
      'WEBGL_compressed_texture_astc',
      'COMPRESSED_SRGB8_ALPHA8_ASTC_4x4_KHR',
    ],
  },
  bc7: {
    linear: ['EXT_texture_compression_bptc', 'COMPRESSED_RGBA_BPTC_UNORM_EXT'],
    srgb: [
      'EXT_texture_compression_bptc',
      'COMPRESSED_SRGB_ALPHA_BPTC_UNORM_EXT',
    ],
  },
  'etc2-rgba8': {
    linear: ['WEBGL_compressed_texture_etc', 'COMPRESSED_RGBA8_ETC2_EAC'],
    srgb: ['WEBGL_compressed_texture_etc', 'COMPRESSED_SRGB8_ALPHA8_ETC2_EAC'],
  },
  's3tc-dxt5': {
    linear: ['WEBGL_compressed_texture_s3tc', 'COMPRESSED_RGBA_S3TC_DXT5_EXT'],
    srgb: [
      'WEBGL_compressed_texture_s3tc_srgb',
      'COMPRESSED_SRGB_ALPHA_S3TC_DXT5_EXT',
    ],
  },
};

/** Resolves a canonical name to an enum owned by the supplied live context. */
export function getCompressedTextureInternalFormat(context, format, srgb) {
  const [extension, constant] =
    FORMATS[format]?.[srgb ? 'srgb' : 'linear'] ?? [];
  return extension && context?.getExtension?.(extension)?.[constant];
}

/**
 * Returns a structured-cloneable compressed texture descriptor. Numeric WebGL
 * enums deliberately remain private to the render context.
 */
export function getCompressedTextureCapabilities(context) {
  const compressedFormats = Object.keys(FORMATS).filter((format) =>
    [false, true].some((srgb) =>
      getCompressedTextureInternalFormat(context, format, srgb)
    )
  );
  return {
    capabilityKey: `compressed-texture-v1:${
      compressedFormats.length ? compressedFormats.join(',') : 'rgba'
    }`,
    compressedFormats,
  };
}

export default {
  getCompressedTextureCapabilities,
  getCompressedTextureInternalFormat,
};
