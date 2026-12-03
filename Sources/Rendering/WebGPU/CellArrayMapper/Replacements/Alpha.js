import vtkWebGPUShaderCache from 'vtk.js/Sources/Rendering/WebGPU/ShaderCache';

function replaceShaderAlpha(publicAPI, model, hash, pipeline, vertexInput) {
  if (publicAPI.isEdgePrimitive()) return;
  const fDesc = pipeline.getShaderDescription('fragment');
  let code = fDesc.getCode();

  const actor = model.WebGPUActor;
  const ppty = actor.getRenderable().getProperty();
  const alphaMode = ppty.getAlphaMode?.() ?? 0;

  let alphaCode;
  if (alphaMode === 1) {
    // MASK: apply texture alpha, discard below cutoff, output opaque
    alphaCode = [
      '  computedColor.a = computedColor.a * _diffuseMap.a;',
      '  if (computedColor.a < mapperUBO.AlphaCutoff) { discard; }',
      '  computedColor.a = 1.0;',
    ];
  } else if (alphaMode === 2) {
    // BLEND: use texture alpha for transparency
    alphaCode = [
      '  computedColor.a = computedColor.a * _diffuseMap.a;',
      '  if (computedColor.a == 0.0) { discard; }',
    ];
  } else {
    // OPAQUE: ignore texture alpha. The property opacity and colour alpha,
    // already in computedColor, still make the prop translucent, as in OpenGL.
    alphaCode = [];
  }

  if (model.meshAppearance && !model.selectionPass) {
    if (model.meshAppearance.textureBlend < 1) {
      // Evaluate the terrain normal before the material's alpha-test discard.
      alphaCode.unshift(
        '  let terrainPosition = input.vertexVC.xyz;',
        '  let terrainNormal = normalize(cross(dpdx(terrainPosition), dpdy(terrainPosition)));',
        '  let terrainShade = 0.25 + 0.65 * abs(dot(terrainNormal, normalize(vec3<f32>(0.3, 0.5, 1.0))));',
        '  computedColor = vec4<f32>(mix(vec3<f32>(terrainShade), computedColor.rgb, mapperUBO.TextureBlend), computedColor.a);'
      );
    }
    // Fade surviving texels without changing the material's mask and depth holes.
    alphaCode.push('  computedColor.a *= mapperUBO.LayerOpacity;');
  }

  code = vtkWebGPUShaderCache.substitute(
    code,
    '//VTK::Alpha::Impl',
    alphaCode
  ).result;
  fDesc.setCode(code);
}

export default replaceShaderAlpha;
