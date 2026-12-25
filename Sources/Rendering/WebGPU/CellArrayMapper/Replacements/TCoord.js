import vtkWebGPUShaderCache from 'vtk.js/Sources/Rendering/WebGPU/ShaderCache';
import vtkWebGPUTypes from 'vtk.js/Sources/Rendering/WebGPU/Types';
import vtkProperty from 'vtk.js/Sources/Rendering/Core/Property';
import {
  findTextureView,
  getTCoordDimension,
  getUV,
} from 'vtk.js/Sources/Rendering/WebGPU/CellArrayMapper/Helpers';

const { Shading } = vtkProperty;

// The textures that go to a variable of the fragment shader as they are, with
// the key of their UV transform, which is also in the name of the variable.
const PLAIN_TEXTURES = [
  ['EmissionTexture', 'emission'],
  ['NormalTexture', 'normal'],
  ['AnisotropyTexture', 'anisotropy'],
  ['CoatTexture', 'coat'],
  ['CoatRoughnessTexture', 'coatRoughness'],
  ['CoatNormalTexture', 'coatNormal'],
  ['DisplacementTexture', 'displacement'],
  ['TransmissionTexture', 'transmission'],
  ['ThicknessTexture', 'thickness'],
  ['IridescenceTexture', 'iridescence'],
  ['IridescenceThicknessTexture', 'iridescenceThickness'],
  ['SheenColorTexture', 'sheenColor'],
  ['SheenRoughnessTexture', 'sheenRoughness'],
  ['DiffuseTransmissionTexture', 'diffuseTransmission'],
  ['DiffuseTransmissionColorTexture', 'diffuseTransmissionColor'],
  ['SpecularTexture', 'specular'],
  ['SpecularColorTexture', 'specularColor'],
];

function replaceShaderTCoord(publicAPI, model, hash, pipeline, vertexInput) {
  if (!vertexInput.hasAttribute('tcoord')) return;

  const vDesc = pipeline.getShaderDescription('vertex');
  const tcoords = vertexInput.getBuffer('tcoord');
  const numComp = vtkWebGPUTypes.getNumberOfComponentsFromBufferFormat(
    tcoords.getArrayInformation()[0].format
  );
  let code = vDesc.getCode();

  // A texture coordinate with one component goes to the fragment shader as
  // vec2(t, 0), so it samples the first row of a 2D texture. The 1D texture
  // of a color ramp is a texture with one row.
  const tcoordOutput = (name, components) => {
    if (components === 1) {
      vDesc.addOutput('vec2<f32>', `${name}VS`);
      return `  output.${name}VS = vec2<f32>(${name}, 0.0);`;
    }
    vDesc.addOutput(`vec${components}<f32>`, `${name}VS`);
    return `  output.${name}VS = ${name};`;
  };

  const actor = model.WebGPUActor.getRenderable();
  const ppty = actor.getProperty();
  const isPBR = ppty.getInterpolation?.() === Shading.PBR;

  const hasTcoord1 = vertexInput.hasAttribute('tcoord1');
  const tcoordImpl = [tcoordOutput('tcoord', numComp)];
  if (hasTcoord1) {
    const tcoords1 = vertexInput.getBuffer('tcoord1');
    const numComp1 = vtkWebGPUTypes.getNumberOfComponentsFromBufferFormat(
      tcoords1.getArrayInformation()[0].format
    );
    tcoordImpl.push(tcoordOutput('tcoord1', numComp1));
  }

  // Always pass through UVs untransformed; transforms are applied per-texture in fragment
  code = vtkWebGPUShaderCache.substitute(
    code,
    '//VTK::TCoord::Impl',
    tcoordImpl
  ).result;
  vDesc.setCode(code);

  const fDesc = pipeline.getShaderDescription('fragment');
  code = fDesc.getCode();

  const transforms = ppty.getTextureTransforms?.() || {};

  const uv = (transformKey) => getUV(transformKey, transforms, hasTcoord1);

  // The shader samples a texture only through a view the mapper bound, and
  // only when the view has the dimension the texture coordinates address, so
  // the shader always matches the bindings. A texture without a source, or
  // one that is not uploaded yet, has no view.
  const tcoordDimension = getTCoordDimension(numComp);
  const boundDimension = (label) =>
    findTextureView(model.textureViews, label)?.getDimension?.();
  // Four-component texture coordinates address no view dimension, and a
  // missing view has none either, so that pair must not count as a match.
  const matchesTCoords = (dimension) =>
    tcoordDimension !== undefined && dimension === tcoordDimension;

  const isSampleable = (label) => matchesTCoords(boundDimension(label));

  const usedTextures = [];
  const sample = (label, transformKey) =>
    `textureSample(${label}, ${label}Sampler, ${uv(transformKey)})`;
  const addTextureSample = (label, transformKey, variable, swizzle = '') => {
    if (isSampleable(label)) {
      usedTextures.push(
        `${variable} = ${sample(label, transformKey)}${swizzle};`
      );
    }
  };

  // A cube map is sampled with the 3D direction in the texture coordinates.
  // The UV transforms are 2D only, so they do not apply to it. The bound view
  // tells if the texture manager made a cube map, also when the texture
  // coordinates have less than three components.
  const diffuseView = findTextureView(model.textureViews, 'DiffuseTexture');
  const diffuseDimension = diffuseView?.getDimension?.();
  const diffuseIsCubeMap = diffuseDimension === 'cube';

  if (diffuseIsCubeMap || matchesTCoords(diffuseDimension)) {
    // As in the OpenGL backend, one component is luminance and two
    // components are luminance and alpha. A view with a swizzle already
    // remaps the channels.
    const diffuseTexture =
      model.textures[model.textureViews.indexOf(diffuseView)];
    const diffuseComponents = diffuseTexture?.getNumberOfComponents?.() ?? 4;
    let swizzle = '';
    if (!diffuseView.getSwizzle?.()) {
      if (diffuseComponents === 1) {
        swizzle = '.rrra';
      } else if (diffuseComponents === 2) {
        swizzle = '.rrrg';
      }
    }
    // A cube map needs a vec3 direction. As in WebGL, a missing third
    // component of the texture coordinates is zero.
    let diffuseCoords = uv('diffuse');
    if (diffuseIsCubeMap) {
      if (numComp >= 3) {
        diffuseCoords = 'input.tcoordVS.xyz';
      } else {
        diffuseCoords = 'vec3<f32>(input.tcoordVS, 0.0)';
      }
    }
    usedTextures.push(
      `_diffuseMap = textureSample(DiffuseTexture, DiffuseTextureSampler, ${diffuseCoords})${swizzle};`
    );
  }

  // ORM texture support: if present, sample R/G/B for AO/Roughness/Metallic
  if (isPBR && isSampleable('ORMTexture')) {
    usedTextures.push(
      `let ormSample = ${sample('ORMTexture', 'rm')};`,
      `_ambientOcclusionMap = ormSample.rrra;`,
      `_roughnessMap = ormSample.ggga;`,
      `_metallicMap = ormSample.bbba;`
    );
  } else if (isPBR) {
    if (isSampleable('RMTexture')) {
      usedTextures.push(
        `let rmSample = ${sample('RMTexture', 'rm')};`,
        `_roughnessMap = rmSample.ggga;`,
        `_metallicMap = rmSample.bbba;`
      );
    } else {
      addTextureSample('RoughnessTexture', 'rm', '_roughnessMap', '.ggga');
      addTextureSample('MetallicTexture', 'rm', '_metallicMap', '.bbba');
    }
    addTextureSample(
      'AmbientOcclusionTexture',
      'ao',
      '_ambientOcclusionMap',
      '.rrra'
    );
  }

  // Only the displacement does without PBR shading.
  PLAIN_TEXTURES.forEach(([label, key]) => {
    if (isPBR || label === 'DisplacementTexture') {
      addTextureSample(label, key, `_${key}Map`);
    }
  });

  code = vtkWebGPUShaderCache.substitute(
    code,
    '//VTK::TCoord::Impl',
    usedTextures
  ).result;
  fDesc.setCode(code);
}

export default replaceShaderTCoord;
