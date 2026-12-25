import { mat3, mat4 } from 'gl-matrix';

import * as macro from 'vtk.js/Sources/macros';
import vtkDataSet from 'vtk.js/Sources/Common/DataModel/DataSet';
import CoincidentTopologyHelper from 'vtk.js/Sources/Rendering/Core/Mapper/CoincidentTopologyHelper';

import vtkProp from 'vtk.js/Sources/Rendering/Core/Prop';
import vtkProperty from 'vtk.js/Sources/Rendering/Core/Property';
import vtkProperty2D from 'vtk.js/Sources/Rendering/Core/Property2D';
import vtkWebGPUBufferManager from 'vtk.js/Sources/Rendering/WebGPU/BufferManager';
import vtkWebGPUUniformBuffer from 'vtk.js/Sources/Rendering/WebGPU/UniformBuffer';
import vtkWebGPUSimpleMapper from 'vtk.js/Sources/Rendering/WebGPU/SimpleMapper';
import vtkWebGPUStorageBuffer from 'vtk.js/Sources/Rendering/WebGPU/StorageBuffer';
import vtkWebGPUTypes from 'vtk.js/Sources/Rendering/WebGPU/Types';
import { getWebGPUContext } from 'vtk.js/Sources/Rendering/WebGPU/Helpers/Context';
import { getSkinningData } from 'vtk.js/Sources/Common/Core/AnimationMixer';
import { UV_TRANSFORM_KEYS } from 'vtk.js/Sources/Rendering/WebGPU/CellArrayMapper/Constants';
import { getMaterialFeatureFlags } from 'vtk.js/Sources/Rendering/WebGPU/CellArrayMapper/Helpers';
import {
  vtkWebGPUPolyDataVS,
  vtkWebGPUPolyDataFS,
} from 'vtk.js/Sources/Rendering/WebGPU/CellArrayMapper/Shaders';
import { updateTextures as updateTexturesHelper } from 'vtk.js/Sources/Rendering/WebGPU/CellArrayMapper/Textures';
import {
  getUsage as getUsageHelper,
  getHashFromUsage as getHashFromUsageHelper,
  getTopologyFromUsage as getTopologyFromUsageHelper,
  buildVertexInput as buildVertexInputHelper,
  usesNormals,
} from 'vtk.js/Sources/Rendering/WebGPU/CellArrayMapper/VertexInput';
import {
  addClipPlaneEntries,
  getClippingPlaneEquationsInCoords,
  MAX_CLIPPING_PLANES,
} from 'vtk.js/Sources/Rendering/WebGPU/Helpers/ClippingPlanes';
import { newStorageArray } from 'vtk.js/Sources/Rendering/WebGPU/Helpers/StorageArray';
import replaceShaderPositionHelper from 'vtk.js/Sources/Rendering/WebGPU/CellArrayMapper/Replacements/Position';
import replaceShaderCoincidentOffsetHelper from 'vtk.js/Sources/Rendering/WebGPU/CellArrayMapper/Replacements/CoincidentOffset';
import replaceShaderNormalHelper from 'vtk.js/Sources/Rendering/WebGPU/CellArrayMapper/Replacements/Normal';
import replaceShaderLightHelper from 'vtk.js/Sources/Rendering/WebGPU/CellArrayMapper/Replacements/Lighting';
import replaceShaderColorHelper from 'vtk.js/Sources/Rendering/WebGPU/CellArrayMapper/Replacements/Color';
import replaceShaderTCoordHelper from 'vtk.js/Sources/Rendering/WebGPU/CellArrayMapper/Replacements/TCoord';
import replaceShaderSelectHelper from 'vtk.js/Sources/Rendering/WebGPU/CellArrayMapper/Replacements/Select';
import replaceShaderAlphaHelper from 'vtk.js/Sources/Rendering/WebGPU/CellArrayMapper/Replacements/Alpha';

const { Resolve } = CoincidentTopologyHelper;
const { FieldAssociations } = vtkDataSet;
const { PrimitiveTypes } = vtkWebGPUBufferManager;
const { Representation, Shading } = vtkProperty;

const { CoordinateSystem } = vtkProp;
const { DisplayLocation } = vtkProperty2D;

const tmp2Mat4 = new Float64Array(16);

// ----------------------------------------------------------------------------
// vtkWebGPUCellArrayMapper methods
// ----------------------------------------------------------------------------

function vtkWebGPUCellArrayMapper(publicAPI, model) {
  // Set our className
  model.classHierarchy.push('vtkWebGPUCellArrayMapper');

  publicAPI.buildPass = (prepass) => {
    if (prepass) {
      model.forceZValue = model.is2D;
      // View nodes keep their parent for life, so the ancestors are found
      // again only for a new parent.
      if (model.contextParent !== model._parent) {
        const { parent, renderer, renderWindow } = getWebGPUContext(
          publicAPI,
          model.is2D ? 'vtkWebGPUActor2D' : 'vtkWebGPUActor'
        );
        model.WebGPUActor = parent;
        model.WebGPURenderer = renderer;
        model.WebGPURenderWindow = renderWindow;
        model.contextParent = model._parent;
      }
      model.actor = model.WebGPUActor.getRenderable();
      model.coordinateSystem = model.actor.getCoordinateSystem();
      model.useRendererMatrix =
        model.coordinateSystem !== CoordinateSystem.DISPLAY;
      model.device = model.WebGPURenderWindow?.getDevice();
    }
  };

  publicAPI.isEdgePrimitive = () =>
    model.primitiveType === PrimitiveTypes.TriangleEdges ||
    model.primitiveType === PrimitiveTypes.TriangleStripEdges;

  publicAPI.shouldSkipPass = () =>
    publicAPI.isEdgePrimitive() && (model.depthOnlyPass || model.selectionPass);

  // Renders myself
  publicAPI.renderForPass = (renderEncoder, depthOnly = false) => {
    model.depthOnlyPass = depthOnly;
    model.selectionPass = renderEncoder?.getPipelineHash?.() === 'sel';
    if (publicAPI.shouldSkipPass()) {
      model.depthOnlyPass = false;
      model.selectionPass = false;
      return;
    }
    publicAPI.prepareToDraw(renderEncoder);
    model.renderEncoder.registerDrawCallback(model.pipeline, publicAPI.draw);
    model.depthOnlyPass = false;
    model.selectionPass = false;
  };

  publicAPI.translucentPass = (prepass) => {
    if (prepass) {
      publicAPI.renderForPass(model.WebGPURenderer.getRenderEncoder());
    }
  };

  publicAPI.opaquePass = (prepass) => {
    if (prepass) {
      publicAPI.renderForPass(model.WebGPURenderer.getRenderEncoder());
    }
  };

  publicAPI.zBufferPass = (prepass) => {
    if (prepass) {
      publicAPI.renderForPass(model.WebGPURenderer.getRenderEncoder(), true);
    }
  };

  publicAPI.opaqueZBufferPass = (prepass) => publicAPI.zBufferPass(prepass);

  publicAPI.updateUBO = () => {
    const actor = model.WebGPUActor.getRenderable();
    const ppty = actor.getProperty();
    const clippingPlanesMTime = model.renderable.getClippingPlanesMTime();
    const backfaceProperty = actor.getBackfaceProperty?.() ?? ppty;
    const selector = model.WebGPURenderer?.getSelector?.();
    const utime = model.UBO.getSendTime();
    // Recentering and moving the actor change the matrices.
    const keyMats = model.WebGPUActor.getKeyMatrices(model.WebGPURenderer);
    // An actor can be given a property object that it had before, which has an
    // old mtime. A selection fills in an id and a depth offset of its own.
    const materialChanged =
      !!selector ||
      !!model._uboSelector ||
      model.uboProperty !== ppty ||
      model.uboBackfaceProperty !== backfaceProperty ||
      publicAPI.getMTime() > utime ||
      ppty.getMTime() > utime ||
      backfaceProperty.getMTime() > utime ||
      model.renderable.getMTime() > utime ||
      clippingPlanesMTime > utime;
    if (
      !materialChanged &&
      model.WebGPUActor.getKeyMatricesTime().getMTime() <= utime
    ) {
      return;
    }

    // Matrix Updates
    model.UBO.setArray('BCWCMatrix', keyMats.bcwc);
    model.UBO.setArray('BCSCMatrix', keyMats.bcsc);
    model.UBO.setArray('MCWCNormals', keyMats.normalMatrix);
    const bufferShift = model.WebGPUActor.getBufferShift(model.WebGPURenderer);
    model.UBO.setArray('BufferShift', [
      bufferShift[0],
      bufferShift[1],
      bufferShift[2],
    ]);

    // Recentering alone does not change these.
    if (materialChanged || actor.getMTime() > utime) {
      // Detect negative-determinant model matrix (odd reflections / negative scale)
      const mcwc = actor.getMatrix();
      const upper3x3 = mat3.fromMat4(mat3.create(), mcwc);
      model.UBO.setValue(
        'FlipFrontFacing',
        mat3.determinant(upper3x3) < 0 ? 1.0 : 0.0
      );
      if (!model.is2D) {
        // glTF KHR_materials_volume thickness is affected by node transforms.
        // Approximate object-space scale in view/world by geometric mean of basis lengths.
        const sx = Math.hypot(mcwc[0], mcwc[1], mcwc[2]);
        const sy = Math.hypot(mcwc[4], mcwc[5], mcwc[6]);
        const sz = Math.hypot(mcwc[8], mcwc[9], mcwc[10]);
        const thicknessScale = Math.cbrt(Math.max(sx * sy * sz, 0));
        model.UBO.setValue('ThicknessScale', thicknessScale);
      }
    }

    // A new actor transform changes only the values above and the clipping
    // planes.
    if (materialChanged) {
      model.uboProperty = ppty;
      model.uboBackfaceProperty = backfaceProperty;
      model._uboSelector = selector;
      model.UBO.setValue(
        'DebugChannel',
        model.renderable?.getDebugChannel?.() ?? 0
      );

      // 2D or 3D
      if (model.is2D) {
        const displayLoc =
          ppty.getDisplayLocation?.() ?? DisplayLocation.BACKGROUND;
        model.UBO.setValue(
          'ZValue',
          displayLoc === DisplayLocation.FOREGROUND ? 1.0 : 0.0
        );
        const aColor = ppty.getColorByReference();
        model.UBO.setValue('AmbientIntensity', 1.0);
        model.UBO.setArray('AmbientColor', [...aColor, 1.0]);
        model.UBO.setArray('DiffuseColor', [...aColor, 1.0]);
        model.UBO.setValue('DiffuseIntensity', 0.0);
        model.UBO.setArray('SpecularColor', [1.0, 1.0, 1.0, 1.0]);
        model.UBO.setValue('SpecularIntensity', 0.0);
        model.UBO.setValue('SpecularPower', 1.0);
        model.UBO.setValue('Roughness', 1.0);
        model.UBO.setValue('BaseIOR', 1.45);
        model.UBO.setValue('Metallic', 0.0);
        model.UBO.setValue('Emission', 1.0);
        model.UBO.setValue('NormalStrength', 1.0);
        model.UBO.setValue('AmbientIntensityBF', 1.0);
        model.UBO.setArray('AmbientColorBF', [...aColor, 1.0]);
        model.UBO.setValue('DiffuseIntensityBF', 0.0);
        model.UBO.setArray('DiffuseColorBF', [...aColor, 1.0]);
        model.UBO.setArray('SpecularColorBF', [1.0, 1.0, 1.0, 1.0]);
        model.UBO.setValue('SpecularIntensityBF', 0.0);
        model.UBO.setValue('RoughnessBF', 1.0);
        model.UBO.setValue('BaseIORBF', 1.45);
        model.UBO.setValue('MetallicBF', 0.0);
        model.UBO.setValue('EmissionBF', 1.0);
        model.UBO.setValue('NormalStrengthBF', 1.0);
        model.UBO.setValue('OpacityBF', ppty.getOpacity());
        // Default specular extension values (identity)
        model.UBO.setValue('SpecularFactor', 1.0);
        model.UBO.setArray('SpecularColorFactor', [1.0, 1.0, 1.0, 1.0]);
      } else {
        // Base Colors
        model.UBO.setValue('AmbientIntensity', ppty.getAmbient());
        model.UBO.setArray('AmbientColor', [
          ...ppty.getAmbientColorByReference(),
          1.0,
        ]);
        model.UBO.setValue('DiffuseIntensity', ppty.getDiffuse());
        model.UBO.setArray('DiffuseColor', [
          ...ppty.getDiffuseColorByReference(),
          1.0,
        ]);
        // Roughness
        model.UBO.setValue('Roughness', ppty.getRoughness());
        model.UBO.setValue('BaseIOR', ppty.getBaseIOR());
        // Metallic
        model.UBO.setValue('Metallic', ppty.getMetallic());
        // Normal
        model.UBO.setValue('NormalStrength', ppty.getNormalStrength());
        // Emission
        model.UBO.setValue('Emission', ppty.getEmission());
        // Specular
        model.UBO.setValue('SpecularIntensity', ppty.getSpecular());
        model.UBO.setValue('SpecularPower', ppty.getSpecularPower());
        model.UBO.setArray('SpecularColor', [
          ...ppty.getSpecularColorByReference(),
          1.0,
        ]);

        // Anisotropy
        model.UBO.setValue('Anisotropy', ppty.getAnisotropy?.() ?? 0);
        model.UBO.setValue(
          'AnisotropyRotation',
          ppty.getAnisotropyRotation?.() ?? 0
        );

        // Clearcoat
        model.UBO.setValue('CoatStrength', ppty.getCoatStrength?.() ?? 0);
        model.UBO.setValue('CoatRoughness', ppty.getCoatRoughness?.() ?? 0);
        model.UBO.setArray('CoatColor', [
          ...(ppty.getCoatColorByReference?.() ?? [1, 1, 1]),
          1.0,
        ]);
        model.UBO.setValue('CoatF0', ppty.getCoatF0?.() ?? 0.04);
        model.UBO.setValue(
          'CoatNormalStrength',
          ppty.getCoatNormalStrength?.() ?? 1
        );

        // Displacement
        model.UBO.setValue(
          'DisplacementFactor',
          ppty.getDisplacementFactor?.() ?? 1
        );

        // Emissive strength
        model.UBO.setValue(
          'EmissiveStrength',
          ppty.getEmissiveStrength?.() ?? 1
        );

        // Occlusion strength
        model.UBO.setValue(
          'OcclusionStrength',
          ppty.getOcclusionStrength?.() ?? 1
        );

        // Transmission
        model.UBO.setValue('Transmission', ppty.getTransmissionFactor?.() ?? 0);

        // Alpha cutoff
        model.UBO.setValue('AlphaCutoff', ppty.getAlphaCutoff?.() ?? 0);

        // Volume
        model.UBO.setValue('ThicknessFactor', ppty.getThicknessFactor?.() ?? 0);
        const attDist = ppty.getAttenuationDistance?.() ?? Infinity;
        model.UBO.setValue(
          'AttenuationDistance',
          Number.isFinite(attDist) ? attDist : 1e10
        );
        model.UBO.setArray('AttenuationColor', [
          ...(ppty.getAttenuationColorByReference?.() ?? [1, 1, 1]),
          1.0,
        ]);

        // Iridescence
        model.UBO.setValue(
          'IridescenceFactor',
          ppty.getIridescenceFactor?.() ?? 0
        );
        model.UBO.setValue('IridescenceIOR', ppty.getIridescenceIOR?.() ?? 1.3);
        model.UBO.setValue(
          'IridescenceThicknessMin',
          ppty.getIridescenceThicknessMinimum?.() ?? 100
        );
        model.UBO.setValue(
          'IridescenceThicknessMax',
          ppty.getIridescenceThicknessMaximum?.() ?? 400
        );

        // Sheen
        const sheenColor = ppty.getSheenColorFactor?.() ?? [0, 0, 0];
        model.UBO.setArray('SheenColor', [...sheenColor, 1.0]);
        model.UBO.setValue(
          'SheenRoughness',
          ppty.getSheenRoughnessFactor?.() ?? 0
        );
        // Diffuse Transmission
        model.UBO.setValue(
          'DiffuseTransmissionFactor',
          ppty.getDiffuseTransmissionFactor?.() ?? 0
        );
        const dtColor = ppty.getDiffuseTransmissionColorFactor?.() ?? [1, 1, 1];
        model.UBO.setArray('DiffuseTransmissionColor', [...dtColor, 1.0]);
        // Dispersion
        model.UBO.setValue('Dispersion', ppty.getDispersion?.() ?? 0);
        // KHR_materials_specular
        model.UBO.setValue('SpecularFactor', ppty.getSpecularFactor?.() ?? 1.0);
        const specColorFactor = ppty.getSpecularColorFactor?.() ?? [1, 1, 1];
        model.UBO.setArray('SpecularColorFactor', [...specColorFactor, 1.0]);

        // UV transform uniforms (for KHR_texture_transform animation support)
        const uvTransforms = ppty.getTextureTransforms?.() || {};
        for (let i = 0; i < model.uvTransformKeys.length; i++) {
          const key = model.uvTransformKeys[i];
          const t = uvTransforms[key];
          if (t && (t.rotation != null || t.scale || t.offset)) {
            const r = t.rotation || 0;
            const cosR = Math.cos(r);
            const sinR = Math.sin(r);
            const sx = t.scale?.[0] ?? 1;
            const sy = t.scale?.[1] ?? 1;
            const ox = t.offset?.[0] ?? 0;
            const oy = t.offset?.[1] ?? 0;
            model.UBO.setArray(`UVT_${key}_RS`, [
              cosR * sx,
              sinR * sx,
              -(sinR * sy),
              cosR * sy,
            ]);
            model.UBO.setArray(`UVT_${key}_Off`, [ox, oy, 0, 0]);
          } else {
            // Identity transform
            model.UBO.setArray(`UVT_${key}_RS`, [1, 0, 0, 1]);
            model.UBO.setArray(`UVT_${key}_Off`, [0, 0, 0, 0]);
          }
        }

        model.UBO.setValue('AmbientIntensityBF', backfaceProperty.getAmbient());
        model.UBO.setArray('AmbientColorBF', [
          ...backfaceProperty.getAmbientColorByReference(),
          1.0,
        ]);
        model.UBO.setValue('DiffuseIntensityBF', backfaceProperty.getDiffuse());
        model.UBO.setArray('DiffuseColorBF', [
          ...backfaceProperty.getDiffuseColorByReference(),
          1.0,
        ]);
        model.UBO.setValue('RoughnessBF', backfaceProperty.getRoughness());
        model.UBO.setValue('BaseIORBF', backfaceProperty.getBaseIOR());
        model.UBO.setValue('MetallicBF', backfaceProperty.getMetallic());
        model.UBO.setValue('EmissionBF', backfaceProperty.getEmission());
        model.UBO.setValue(
          'NormalStrengthBF',
          backfaceProperty.getNormalStrength()
        );
        model.UBO.setValue(
          'SpecularIntensityBF',
          backfaceProperty.getSpecular()
        );
        model.UBO.setArray('SpecularColorBF', [
          ...backfaceProperty.getSpecularColorByReference(),
          1.0,
        ]);
        model.UBO.setValue('OpacityBF', backfaceProperty.getOpacity());
      }

      // Edge and Misc
      const edgeColor = ppty.getEdgeColorByReference?.();
      if (edgeColor) model.UBO.setArray('EdgeColor', [...edgeColor, 1.0]);
      model.UBO.setValue('LineWidth', ppty.getLineWidth());
      const edgeLikeRepresentation =
        model.primitiveType === PrimitiveTypes.TriangleEdges ||
        model.primitiveType === PrimitiveTypes.TriangleStripEdges ||
        ppty.getRepresentation() === Representation.WIREFRAME;
      model.UBO.setValue(
        'Opacity',
        edgeLikeRepresentation ? ppty.getEdgeOpacity() : ppty.getOpacity()
      );
      // In a selection pass, the selector gives the prop its selection id.
      const runtimePropID = model.WebGPUActor.getPropID();
      let propID = runtimePropID;
      if (selector?.getPropIDForSelection) {
        propID = selector.getPropIDForSelection(runtimePropID, actor) + 1;
      }
      model.UBO.setValue('PropID', propID);
      const cp = publicAPI.getCoincidentParameters();
      model.UBO.setValue('CoincidentFactor', cp.factor);
      model.UBO.setValue('CoincidentOffset', cp.offset);
      model.UBO.setValue('CellScalarOffset', model.cellOffset);
      model.UBO.setValue('NumClipPlanes', 0);
      model.UBO.setValue('CellOffset', model.cellOffset);
    }

    if (!model.is2D && model.useRendererMatrix) {
      const center = model.WebGPURenderer.getStabilizedCenterByReference();
      mat4.fromTranslation(tmp2Mat4, [-center[0], -center[1], -center[2]]);
      const numClipPlanes = getClippingPlaneEquationsInCoords(
        model.renderable,
        tmp2Mat4,
        model.clipPlanes
      );
      model.UBO.setValue('NumClipPlanes', numClipPlanes);

      if (numClipPlanes > 0) {
        for (let i = 0; i < numClipPlanes; i++) {
          model.UBO.setArray(`ClipPlane${i}`, model.clipPlanes[i]);
        }
      }
    }

    // Only send if needed
    model.UBO.sendIfNeeded(model.WebGPURenderWindow.getDevice());
  };

  publicAPI.haveWideLines = () => {
    const actor = model.WebGPUActor.getRenderable();
    const representation = actor.getProperty().getRepresentation();
    if (actor.getProperty().getLineWidth() <= 1.0) {
      return false;
    }
    if (model.primitiveType === PrimitiveTypes.Points) {
      return false;
    }
    if (
      model.primitiveType === PrimitiveTypes.Triangles ||
      model.primitiveType === PrimitiveTypes.TriangleStrips
    ) {
      return representation === Representation.WIREFRAME;
    }
    return true;
  };

  publicAPI.getCullMode = () => {
    const actor = model.WebGPUActor.getRenderable();
    const property = actor.getProperty();

    let frontCull = property.getFrontfaceCulling();
    let backCull = property.getBackfaceCulling();

    // Detect negative determinant from the model matrix (negative scale).
    // When the determinant is negative, triangle winding is flipped,
    // so we must swap the cull mode per the glTF spec.
    if (frontCull || backCull) {
      const mcwc = actor.getMatrix();
      const upper3x3 = mat3.fromMat4(mat3.create(), mcwc);
      if (mat3.determinant(upper3x3) < 0) {
        const tmp = frontCull;
        frontCull = backCull;
        backCull = tmp;
      }
    }

    if (frontCull) {
      return 'front';
    }
    if (backCull) {
      return 'back';
    }
    return 'none';
  };

  publicAPI.getPipelineSettings = () => ({
    primitive: {
      cullMode: publicAPI.getCullMode(),
    },
  });

  publicAPI.getCoincidentParameters = () => {
    let cp = {
      factor: 0.0,
      offset: 0.0,
    };

    const actor = model.WebGPUActor?.getRenderable();
    const prop = actor?.getProperty?.();
    if (!prop) {
      return cp;
    }

    if (
      // backwards compat with code that (errorneously) set this to boolean
      // eslint-disable-next-line eqeqeq
      model.renderable.getResolveCoincidentTopology() ==
        Resolve.PolygonOffset ||
      (prop.getEdgeVisibility() &&
        prop.getRepresentation() === Representation.SURFACE)
    ) {
      const primType = model.primitiveType;
      if (
        primType === PrimitiveTypes.Points ||
        prop.getRepresentation() === Representation.POINTS
      ) {
        cp = model.renderable.getCoincidentTopologyPointOffsetParameter();
      } else if (
        primType === PrimitiveTypes.Lines ||
        prop.getRepresentation() === Representation.WIREFRAME
      ) {
        cp = model.renderable.getCoincidentTopologyLineOffsetParameters();
      } else if (
        primType === PrimitiveTypes.Triangles ||
        primType === PrimitiveTypes.TriangleStrips
      ) {
        cp = model.renderable.getCoincidentTopologyPolygonOffsetParameters();
      }

      if (
        primType === PrimitiveTypes.TriangleEdges ||
        primType === PrimitiveTypes.TriangleStripEdges
      ) {
        cp = model.renderable.getCoincidentTopologyPolygonOffsetParameters();
        cp.factor /= 2.0;
        cp.offset /= 2.0;
      }
    }

    // Hardware point picking always offsets due to the saved depth buffer.
    const selector = model.WebGPURenderer?.getSelector?.();
    if (
      selector &&
      selector.getFieldAssociation() ===
        FieldAssociations.FIELD_ASSOCIATION_POINTS
    ) {
      cp.offset -= 2.0;
    }

    return cp;
  };

  // Skinning SSBO ---
  publicAPI.updateSkinSSBO = () => {
    const actor = model.WebGPUActor.getRenderable();
    const skinningData = getSkinningData(actor);

    if (!skinningData) {
      model._hasSkinning = false;
      if (model._skinSSBO) {
        model._skinSSBO = null;
        model.SSBO = null;
      }
      return;
    }

    const { jointMatrices, jointCount } = skinningData;
    model._hasSkinning = true;

    // Create or resize the SSBO if joint count changed
    if (!model._skinSSBO || model._skinJointCount !== jointCount) {
      model._skinSSBO = vtkWebGPUStorageBuffer.newInstance({
        label: 'skinJointSSBO',
      });
      model._skinSSBO.addEntry('JointMatrix', 'mat4x4<f32>');
      model._skinSSBO.setNumberOfInstances(jointCount);
      model._skinJointCount = jointCount;
      model.SSBO = model._skinSSBO;
    }

    // Write all joint matrices
    model._skinSSBO.setAllInstancesFromArray('JointMatrix', jointMatrices);

    // Send to GPU
    const device = model.WebGPURenderWindow.getDevice();
    model._skinSSBO.send(device);
  };

  publicAPI.updateCellScalarSSBO = () => {
    if (publicAPI.isEdgePrimitive()) {
      model._cellColorSSBO = null;
      return;
    }

    if (!model._usesCellScalars) {
      model._cellColorSSBO = null;
      return;
    }

    const c = model.renderable.getColorMapColors();

    if (!c) {
      model._cellColorSSBO = null;
      return;
    }

    const cdata = c.getData();
    const numTuples = c.getNumberOfTuples();
    if (!cdata || !numTuples) {
      model._cellColorSSBO = null;
      return;
    }

    // The vertex input is also built again for a selection and after it, for new
    // points and for a new buffer shift. Unsigned char RGBA scalars are the colors
    // themselves, so an edit in place can show in the time of the data set or the
    // mapper only.
    const inputs = [model.device, c.getMTime()];
    const isInputArray = [
      model.currentInput.getPointData(),
      model.currentInput.getCellData(),
      model.currentInput.getFieldData(),
    ].some((data) => data?.getArrays().includes(c));
    if (isInputArray) {
      inputs.push(model.inputMTime, model.renderable.getMTime());
    }
    if (model._cellColorSSBO && sameValues(model.cellColorInputs, inputs)) {
      return;
    }
    model.cellColorInputs = inputs;

    if (!model._cellColorSSBO) {
      model._cellColorSSBO = vtkWebGPUStorageBuffer.newInstance({
        label: 'cellColorSSBO',
      });
    } else {
      model._cellColorSSBO.clearData();
      model._cellColorSSBO.setLabel('cellColorSSBO');
    }

    model._cellColorSSBO.addEntry('CellColor', 'vec4<f32>');
    model._cellColorSSBO.setNumberOfInstances(numTuples);
    model._cellColorSSBO.setAllInstancesFromArrayColorToFloat(
      'CellColor',
      cdata
    );
    model._cellColorSSBO.send(model.device);
  };

  publicAPI.replaceShaderPosition = (hash, pipeline, vertexInput) => {
    replaceShaderPositionHelper(publicAPI, model, hash, pipeline, vertexInput);
  };
  model.shaderReplacements.set(
    'replaceShaderPosition',
    publicAPI.replaceShaderPosition
  );

  // Give the fragment shader the function vtkCellId(), which returns the
  // global cell id of the fragment. WGSL
  // accepts module declarations in any order, so the function can come first,
  // but the enable directive must be the first statement of the module.
  publicAPI.addCellIdToFragmentShader = (pipeline) => {
    if (!model.usePrimitiveIndex) {
      return;
    }
    const fDesc = pipeline.getShaderDescription('fragment');
    fDesc.addBuiltinInput('u32', '@builtin(primitive_index) primitiveIndex');
    const usesMap = model.activeCellStorage.includes(
      model.cellStorage.primitiveMap
    );
    const header = [
      'enable primitive_index;',
      'fn vtkCellId(primitiveIndex: u32) -> u32 {',
    ];
    if (usesMap) {
      header.push('  return cellPrimitiveMap[primitiveIndex];');
    } else {
      header.push('  return primitiveIndex + mapperUBO.CellOffset;');
    }
    header.push('}');
    let code = fDesc.getCode();
    const numComp = model.cellTCoordComponents;
    if (numComp) {
      // cell color coordinates replace the interpolated ones
      let type = `vec${numComp}<f32>`;
      if (numComp === 1) {
        type = 'f32';
      }
      const values = [];
      for (let i = 0; i < numComp; i++) {
        values.push(`cellTCoords[${numComp}u * cellId + ${i}u]`);
      }
      header.push(
        `fn vtkCellTCoord(primitiveIndex: u32) -> ${type} {`,
        '  let cellId = vtkCellId(primitiveIndex);',
        `  return ${type}(${values.join(', ')});`,
        '}'
      );
      code = code.replaceAll(
        'input.colorTCoordVS',
        'vtkCellTCoord(input.primitiveIndex)'
      );
    }
    header.push(code);
    fDesc.setCode(header.join('\n'));
  };

  publicAPI.replaceShaderCoincidentOffset = (hash, pipeline, vertexInput) => {
    replaceShaderCoincidentOffsetHelper(
      publicAPI,
      model,
      hash,
      pipeline,
      vertexInput
    );
  };
  model.shaderReplacements.set(
    'replaceShaderCoincidentOffset',
    publicAPI.replaceShaderCoincidentOffset
  );

  // The WGSL expression of the matrix that transforms a cell normal from
  // model coordinates to world coordinates in the fragment shader.
  publicAPI.getCellNormalMatrix = () => 'mapperUBO.MCWCNormals';

  publicAPI.usesCellNormals = () =>
    model.activeCellStorage.includes(model.cellStorage.normals);

  publicAPI.replaceShaderNormal = (hash, pipeline, vertexInput) => {
    replaceShaderNormalHelper(publicAPI, model, hash, pipeline, vertexInput);
  };
  model.shaderReplacements.set(
    'replaceShaderNormal',
    publicAPI.replaceShaderNormal
  );

  // we only apply lighting when there is a "var normal" declaration in the
  // fragment shader code. That is the lighting trigger.
  publicAPI.replaceShaderLight = (hash, pipeline, vertexInput) => {
    replaceShaderLightHelper(publicAPI, model, hash, pipeline, vertexInput);
  };
  model.shaderReplacements.set(
    'replaceShaderLight',
    publicAPI.replaceShaderLight
  );

  publicAPI.replaceShaderColor = (hash, pipeline, vertexInput) => {
    replaceShaderColorHelper(publicAPI, model, hash, pipeline, vertexInput);
  };
  model.shaderReplacements.set(
    'replaceShaderColor',
    publicAPI.replaceShaderColor
  );

  publicAPI.replaceShaderTCoord = (hash, pipeline, vertexInput) => {
    replaceShaderTCoordHelper(publicAPI, model, hash, pipeline, vertexInput);
  };
  model.shaderReplacements.set(
    'replaceShaderTCoord',
    publicAPI.replaceShaderTCoord
  );

  // Selection ids. The selection pass adds 1 to attributeID, so the shaders
  // write the raw id.
  // - Primitive index path: the index values are point ids, so vertex_index
  //   is the point id of a vertex and the flat output gives the first point
  //   of the primitive. vtkCellId() gives the cell id.
  // - Flat path: the selectId vertex attribute of the provoking vertex.
  // - A subclass that makes its own vertex buffers writes zero ids.
  publicAPI.replaceShaderSelect = (hash, pipeline, vertexInput) => {
    replaceShaderSelectHelper(publicAPI, model, hash, pipeline, vertexInput);
  };
  model.shaderReplacements.set(
    'replaceShaderSelect',
    publicAPI.replaceShaderSelect
  );

  publicAPI.replaceShaderAlpha = (hash, pipeline, vertexInput) => {
    replaceShaderAlphaHelper(publicAPI, model, hash, pipeline, vertexInput);
  };
  model.shaderReplacements.set(
    'replaceShaderAlpha',
    publicAPI.replaceShaderAlpha
  );

  publicAPI.getUsage = (rep, i) => getUsageHelper(rep, i);

  publicAPI.getHashFromUsage = (usage) => getHashFromUsageHelper(usage);

  publicAPI.getTopologyFromUsage = (usage) => getTopologyFromUsageHelper(usage);

  publicAPI.buildVertexInput = () => {
    buildVertexInputHelper(publicAPI, model);
  };

  publicAPI.updateTextures = () => {
    updateTexturesHelper(publicAPI, model);
  };

  // compute a unique hash for a pipeline, this needs to be unique enough to
  // capture any pipeline code changes (which includes shader changes)
  // or vertex input changes/ bind groups/ etc
  publicAPI.computePipelineHash = () => {
    let pipelineHash = `pd${model.useRendererMatrix ? 'r' : ''}${
      model.forceZValue ? 'z' : ''
    }`;
    if (model.depthOnlyPass) {
      pipelineHash += 'd';
    }
    if (model.selectionPass) {
      pipelineHash += 's';
    }

    if (
      model.primitiveType === PrimitiveTypes.TriangleEdges ||
      model.primitiveType === PrimitiveTypes.TriangleStripEdges
    ) {
      pipelineHash += 'edge';
    } else {
      if (model.vertexInput.hasAttribute(`normalMC`)) {
        pipelineHash += `n`;
      }
      if (model.vertexInput.hasAttribute(`tangentMC`)) {
        pipelineHash += `tg`;
      }
      if (model.vertexInput.hasAttribute(`colorVI`)) {
        pipelineHash += `c`;
      }
      if (model.vertexInput.hasAttribute(`tcoord`)) {
        const tcoords = model.vertexInput.getBuffer('tcoord');
        const numComp = vtkWebGPUTypes.getNumberOfComponentsFromBufferFormat(
          tcoords.getArrayInformation()[0].format
        );
        pipelineHash += `t${numComp}`;
        if (model.vertexInput.hasAttribute('tcoord1')) {
          pipelineHash += 'tc1';
        }
      }
      if (model.vertexInput.hasAttribute(`colorTCoord`)) {
        const colorTCoords = model.vertexInput.getBuffer('colorTCoord');
        const numComp = vtkWebGPUTypes.getNumberOfComponentsFromBufferFormat(
          colorTCoords.getArrayInformation()[0].format
        );
        pipelineHash += `ct${numComp}`;
      }
      if (model.textures.length) {
        const textureLabels = model.textureViews
          .map(
            (view, i) =>
              `${view.getLabel?.() ?? ''}/${view.getDimension?.() ?? ''}/${
                model.textures[i]?.getFormat?.() ?? ''
              }`
          )
          .join(',');
        pipelineHash += `tx${model.textures.length}:${textureLabels}`;
      }

      const actor = model.WebGPUActor?.getRenderable?.();
      const ppty = actor?.getProperty?.();
      if (ppty) {
        const isPBR = ppty.getInterpolation?.() === Shading.PBR;
        const isEnabled = (value) => (value ? 1 : 0);
        const {
          hasAnisotropy,
          hasClearCoat,
          hasCoatNormalTexture,
          hasDiffuseTransmission,
          hasDispersion,
          hasIridescence,
          hasKHRSpecular,
          hasSheen,
          hasTransmission,
          hasVolume,
        } = isPBR
          ? getMaterialFeatureFlags(ppty)
          : {
              hasAnisotropy: false,
              hasClearCoat: false,
              hasCoatNormalTexture: false,
              hasDiffuseTransmission: false,
              hasDispersion: false,
              hasIridescence: false,
              hasKHRSpecular: false,
              hasSheen: false,
              hasTransmission: false,
              hasVolume: false,
            };
        const textureTransforms = ppty.getTextureTransforms?.() || {};
        pipelineHash += [
          `li${isEnabled(ppty.getLighting?.())}`,
          `pbr${isEnabled(isPBR)}`,
          `an${isEnabled(hasAnisotropy)}`,
          `cc${isEnabled(hasClearCoat)}`,
          `nm${isEnabled(ppty.getNormalTexture?.())}`,
          `cnm${isEnabled(hasCoatNormalTexture)}`,
          `vol${isEnabled(hasVolume)}`,
          `tr${isEnabled(
            hasTransmission &&
              model.WebGPURenderer?.getOpaqueColorTextureView?.()
          )}`,
          `ac${isEnabled((ppty.getAlphaCutoff?.() ?? 0) > 0)}`,
          `am${ppty.getAlphaMode?.() ?? 0}`,
          `ir${isEnabled(hasIridescence)}`,
          `tt${
            Object.keys(textureTransforms).length
              ? Object.keys(textureTransforms).sort().join(',')
              : '0'
          }`,
          `sh${isEnabled(hasSheen)}`,
          `dt${isEnabled(hasDiffuseTransmission)}`,
          `dp${isEnabled(hasDispersion)}`,
          `sp${isEnabled(hasKHRSpecular)}`,
        ].join('');
      }
    }

    if (model._usesCellNormals) {
      pipelineHash += `cn`;
    }

    if (model.usePrimitiveIndex) {
      // the storage buffers change the bind group layout and the shaders
      pipelineHash += 'pi';
      for (let i = 0; i < model.activeCellStorage.length; i++) {
        pipelineHash += model.activeCellStorage[i].getLabel();
      }
      pipelineHash += `ct${model.cellTCoordComponents}`;
      if (model.selectionPass) {
        const selector = model.WebGPURenderer?.getSelector?.();
        pipelineHash += `sa${selector?.getFieldAssociation()}`;
      }
    }

    if (model.SSBO) {
      pipelineHash += `ssbo`;
    }

    if (model._hasSkinning) {
      pipelineHash += `skin${model._skinJointCount}`;
    }

    const uhash = publicAPI.getHashFromUsage(model.usage);
    pipelineHash += uhash;
    // Wide lines use an instanced vertex shader. Thin lines draw once.
    if (publicAPI.haveWideLines()) {
      pipelineHash += 'wideLines';
    }
    pipelineHash += `cm${publicAPI.getCullMode()}`;
    pipelineHash += model.renderEncoder.getPipelineHash();

    model.pipelineHash = pipelineHash;
  };

  // What is reused is kept with the inputs that it was made from. The inputs
  // are read into the next list of a record, compared with the current list,
  // and kept once the work is done again. The two lists take turns, so that
  // none is copied.
  function haveInputsChanged({ current, next }) {
    return !sameValues(current, next);
  }

  function keepInputs(record) {
    const { current, next } = record;
    record.current = next;
    // Replaced data must not stay alive in this list.
    record.next = current.fill(undefined);
  }

  // A mapper draws with one encoder per pass. What it prepared for each of them
  // is kept until its inputs change. New textures or vertex buffers drop it for
  // all encoders, also for one that is no longer drawn with.
  function getEncoderState(renderEncoder) {
    let state = model.encoderStates.get(renderEncoder);
    if (!state) {
      state = {
        pipelineInputs: { current: [], next: [] },
        drawInputs: { current: [], next: [] },
        pipelineHash: null,
        pipeline: null,
      };
      model.encoderStates.set(renderEncoder, state);
    }
    return state;
  }

  // The device, the pass and the coordinate system of a draw.
  function readPassInputs(inputs, renderEncoder) {
    inputs[0] = model.device;
    inputs[1] = renderEncoder.getPipelineHash();
    inputs[2] = model.depthOnlyPass;
    inputs[3] = model.selectionPass;
    inputs[4] = model.useRendererMatrix;
    inputs[5] = model.forceZValue;
    return 6;
  }

  // Everything that the pipeline hash is computed from besides the textures and
  // the vertex input, for the current render encoder. The entries of a storage
  // buffer are part of the shader, and a buffer that was laid out again has a
  // new bind group time.
  function readPipelineInputs(inputs) {
    const renderer = model.WebGPURenderer;
    const selector = renderer?.getSelector?.();
    const property = model.WebGPUActor?.getRenderable?.()?.getProperty?.();
    let n = readPassInputs(inputs, model.renderEncoder);
    inputs[n++] = property;
    inputs[n++] = property?.getMTime();
    inputs[n++] = publicAPI.getCullMode();
    inputs[n++] = model.SSBO;
    inputs[n++] = model.SSBO?.getBindGroupTime?.().getMTime();
    inputs[n++] = model._hasSkinning;
    inputs[n++] = model._skinJointCount;
    inputs[n++] = renderer?.getOpaqueColorTextureView?.();
    inputs[n++] = selector;
    inputs[n++] = selector?.getFieldAssociation();
  }

  const superUpdatePipeline = publicAPI.updatePipeline;
  publicAPI.updatePipeline = () => {
    if (!model.comparesInputs) {
      superUpdatePipeline();
      return;
    }
    const state = getEncoderState(model.renderEncoder);
    readPipelineInputs(state.pipelineInputs.next);
    if (state.pipeline && !haveInputsChanged(state.pipelineInputs)) {
      model.pipelineHash = state.pipelineHash;
      model.pipeline = state.pipeline;
      return;
    }
    superUpdatePipeline();
    keepInputs(state.pipelineInputs);
    state.pipelineHash = model.pipelineHash;
    // A pipeline that still compiles has no handle. It is not reused, because
    // a synchronous frame has to create the handle.
    state.pipeline = model.pipeline.getHandle() ? model.pipeline : null;
  };

  const superReleaseGraphicsResources = publicAPI.releaseGraphicsResources;
  publicAPI.releaseGraphicsResources = () => {
    model.textureInputs.current.length = 0;
    model.vertexInputs.current.length = 0;
    model.cellColorInputs.length = 0;
    model.encoderStates = new WeakMap();
    model.drawRecord = null;
    superReleaseGraphicsResources();
    // Texture entries pair with the released views by index.
    model.textures.length = 0;
    model.sourceTextures.length = 0;
    model.texturesPending = false;
    model._transmissionBgView = null;
  };

  // The IO structs are always replaced last, after all other replacements
  // (also those of subclasses) used vtkCellId() and input.colorTCoordVS.
  const superReplaceShaderIOStructs = publicAPI.replaceShaderIOStructs;
  publicAPI.replaceShaderIOStructs = (hash, pipeline, vertexInput) => {
    publicAPI.addCellIdToFragmentShader(pipeline);
    superReplaceShaderIOStructs(hash, pipeline, vertexInput);
  };

  // The cell arrays are storage buffers in the mapper bind group.
  const superGetBindables = publicAPI.getBindables;
  publicAPI.getBindables = () => [
    ...superGetBindables(),
    ...model.activeCellStorage,
  ];

  // Updates the textures, the vertex input and the cell storage, each only
  // when one of its inputs changed. A new color keeps the vertex input, and a
  // new position keeps them all.
  function refreshBuffers() {
    const actor = model.WebGPUActor.getRenderable();
    const property = actor.getProperty();
    const mapper = model.renderable;

    // handle textures if not edges
    if (!publicAPI.isEdgePrimitive()) {
      const inputs = model.textureInputs.next;
      inputs[0] = model.device;
      inputs[1] = actor.getTextures()[0];
      inputs[2] = property;
      inputs[3] = property.getMTime();
      inputs.length = readTextureInputs(inputs, 4);
      if (model.texturesPending || haveInputsChanged(model.textureInputs)) {
        publicAPI.updateTextures();
        // The update lists the source textures again.
        inputs.length = readTextureInputs(inputs, 4);
        keepInputs(model.textureInputs);
        model.encoderStates = new WeakMap();
      }
    }

    const representation = property.getRepresentation();
    const selector = model.WebGPURenderer.getSelector?.();
    const inputs = model.vertexInputs.next;
    let n = 0;
    inputs[n++] = model.device;
    inputs[n++] = model.currentInput;
    inputs[n++] = model.cellArray;
    inputs[n++] = model.primitiveType;
    inputs[n++] = model.cellOffset;
    inputs[n++] = mapper;
    inputs[n++] = representation;
    inputs[n++] = usesNormals(model, property);
    inputs[n++] = selector;
    inputs[n++] = selector?.getFieldAssociation();
    n = readVertexInputs(inputs, n);
    // This time includes the lookup table.
    inputs[n] = mapper.getMTime();
    inputs.length = n + 1;
    if (haveInputsChanged(model.vertexInputs)) {
      // handle per primitive type
      model.usage = publicAPI.getUsage(representation, model.primitiveType);
      publicAPI.buildVertexInput();
      publicAPI.updateCellScalarSSBO();

      const vbo = model.vertexInput.getBuffer('vertexBC');
      publicAPI.setNumberOfVertices(
        vbo.getSizeInBytes() / vbo.getStrideInBytes()
      );
      publicAPI.setTopology(publicAPI.getTopologyFromUsage(model.usage));
      // The first use gives a mapper its lookup table.
      inputs[n] = mapper.getMTime();
      keepInputs(model.vertexInputs);
      model.encoderStates = new WeakMap();
    }
  }

  // The inputs of the vertex input that change without a setter of this mapper.
  // An array that is older than the data set comes and goes without a new time
  // of the data set.
  function readVertexInputs(inputs, start) {
    const mapper = model.renderable;
    const shift = model.WebGPUActor.getBufferShift(model.WebGPURenderer);
    const pointData = model.currentInput.getPointData();
    const numberOfArrays = pointData.getNumberOfArrays();
    let n = start;
    inputs[n++] = model.inputMTime;
    inputs[n++] = mapper.getColorMapColors?.();
    inputs[n++] = mapper.getColorCoordinates?.();
    inputs[n++] = shift[0];
    inputs[n++] = shift[1];
    inputs[n++] = shift[2];
    for (let i = 0; i < numberOfArrays; i++) {
      inputs[n++] = pointData.getArrayByIndex(i);
    }
    return n;
  }

  // The inputs of the textures that change without the actor or its property.
  // Image data that feeds a texture changes without the texture. A cube map has
  // an image for each face, in the ports after the first.
  function readTextureInputs(inputs, start) {
    const renderer = model.WebGPURenderer;
    const opaqueView = renderer.getOpaqueColorTextureView?.();
    let n = start;
    inputs[n++] = model.renderable.getColorTextureMap?.();
    inputs[n++] = renderer.getRenderable().getEnvironmentTexture?.();
    inputs[n++] = opaqueView;
    inputs[n++] = opaqueView?.getTexture();
    for (let i = 0; i < model.sourceTextures.length; i++) {
      const texture = model.sourceTextures[i];
      inputs[n++] = texture;
      inputs[n++] = texture.getMTime();
      let image = texture.getInputData();
      for (let port = 1; image; port++) {
        inputs[n++] = image.getMTime();
        image = texture.getInputData(port);
      }
    }
    return n;
  }

  // Everything that prepareToDraw reads for one encoder, and what it changes
  // for all of them, so that a preparation for another encoder in between does
  // not go unnoticed. The time of this mapper includes all that its setters
  // change, as the cell array and the renderable. The time of an actor includes
  // those of its property and backface property, but the actor does not count as
  // modified when it is given a property object that it had before.
  function readDrawInputs(inputs, renderEncoder) {
    const { actor } = model;
    const mapper = model.renderable;
    const renderer = model.WebGPURenderer;
    let n = readPassInputs(inputs, renderEncoder);
    inputs[n++] = publicAPI.getMTime();
    inputs[n++] = mapper.getMTime();
    inputs[n++] = mapper.getClippingPlanesMTime();
    inputs[n++] = actor.getMTime();
    inputs[n++] = actor.getProperty();
    inputs[n++] = actor.getBackfaceProperty?.();
    inputs[n++] = renderer;
    inputs[n++] = renderer.getStabilizedTime();
    inputs[n++] = model.SSBO;
    inputs[n++] = model.additionalBindables;
    inputs[n++] = model.UBO.getSendTime();
    n = readVertexInputs(inputs, n);
    inputs.length = readTextureInputs(inputs, n);
  }

  // Selection, skinning and textures still loading update every frame.
  // Subclasses prepare from inputs of their own.
  function canReuseDraw() {
    return (
      model.classHierarchy[model.classHierarchy.length - 1] ===
        'vtkWebGPUCellArrayMapper' &&
      !model.texturesPending &&
      !model.WebGPURenderer.getSelector?.() &&
      !getSkinningData(model.actor)
    );
  }

  // When nothing prepareToDraw reads changed since the last preparation for
  // this encoder, the buffers, uniforms, bindings and pipeline are reused.
  const superPrepareToDraw = publicAPI.prepareToDraw;
  publicAPI.prepareToDraw = (renderEncoder) => {
    if (!model.comparesInputs) {
      superPrepareToDraw(renderEncoder);
      return;
    }
    // Read here and not in the build pass: a composite actor can rewrite
    // the geometry of its helper actors when a later pass begins.
    model.inputMTime = model.currentInput?.getMTime();
    const canReuse = canReuseDraw();
    if (canReuse) {
      const state = getEncoderState(renderEncoder);
      readDrawInputs(state.drawInputs.next, renderEncoder);
      if (state.pipeline && !haveInputsChanged(state.drawInputs)) {
        model.renderEncoder = renderEncoder;
        model.pipelineHash = state.pipelineHash;
        model.pipeline = state.pipeline;
        model.drawRecordAllowed = true;
        return;
      }
    }
    model.drawRecord = null;
    model.drawRecordAllowed = false;
    superPrepareToDraw(renderEncoder);
    if (canReuse) {
      // The preparation changes some of the inputs: the first use gives a
      // mapper its lookup table and an actor its property. It also starts a new
      // state for new buffers.
      const { drawInputs } = getEncoderState(renderEncoder);
      readDrawInputs(drawInputs.next, renderEncoder);
      keepInputs(drawInputs);
    }
  };

  // The bind group, buffers and counts of the last draw, kept while
  // prepareToDraw reuses everything. Bindables can be reallocated by their
  // owners outside of prepareToDraw (a resized texture, a storage buffer
  // sent with a new size), which gives them a new bind group time.
  function recordDraw(renderEncoder) {
    const pipeline = renderEncoder.getBoundPipeline();
    const bindGroupIndex = pipeline.getBindGroupLayoutIndex(
      model.bindGroup.getLabel()
    );
    if (bindGroupIndex < 0) {
      return null;
    }
    const record = {
      pipeline,
      bindGroupIndex,
      bindGroup: model.bindGroup.getBindGroup(pipeline.getDevice()),
      bindGroupTime: model.bindGroup.getBindGroupTime().getMTime(),
      bindables: publicAPI.getBindables(),
      vertexBuffers: [],
      indexBuffer: null,
      indexFormat: null,
      indexCount: model.vertexInput.getIndexBuffer()?.getIndexCount(),
      numberOfVertices: model.numberOfVertices,
      numberOfInstances: model.numberOfInstances,
    };
    pipeline.bindVertexInput(
      {
        setVertexBuffer: (slot, buffer) => {
          record.vertexBuffers[slot] = buffer;
        },
        setIndexBuffer: (buffer, format) => {
          record.indexBuffer = buffer;
          record.indexFormat = format;
        },
      },
      model.vertexInput
    );
    return record;
  }

  function isRecordCurrent(record, renderEncoder) {
    if (
      record.pipeline !== renderEncoder.getBoundPipeline() ||
      model.bindGroup.getBindGroupTime().getMTime() !== record.bindGroupTime ||
      model.bindGroup.getMTime() > record.bindGroupTime
    ) {
      return false;
    }
    const bindables = record.bindables;
    for (let i = 0; i < bindables.length; i++) {
      if (bindables[i].getBindGroupTime().getMTime() > record.bindGroupTime) {
        return false;
      }
    }
    return true;
  }

  const superDraw = publicAPI.draw;
  publicAPI.draw = (renderEncoder) => {
    const record = model.drawRecord;
    if (!record || !isRecordCurrent(record, renderEncoder)) {
      superDraw(renderEncoder);
      model.drawRecord =
        model.drawRecordAllowed &&
        model.numberOfVertices > 0 &&
        model.numberOfInstances > 0
          ? recordDraw(renderEncoder)
          : null;
      return;
    }
    renderEncoder.setBindGroup(record.bindGroupIndex, record.bindGroup);
    model.WebGPURenderer?.bindUBO(renderEncoder);
    const vertexBuffers = record.vertexBuffers;
    for (let i = 0; i < vertexBuffers.length; i++) {
      renderEncoder.setVertexBuffer(i, vertexBuffers[i]);
    }
    if (record.indexBuffer) {
      renderEncoder.setIndexBuffer(record.indexBuffer, record.indexFormat);
      renderEncoder.drawIndexed(
        record.indexCount,
        record.numberOfInstances,
        0,
        0,
        0
      );
    } else {
      renderEncoder.draw(
        record.numberOfVertices,
        record.numberOfInstances,
        0,
        0
      );
    }
  };

  function sameValues(a, b) {
    if (a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        return false;
      }
    }
    return true;
  }

  publicAPI.updateBuffers = () => {
    refreshBuffers();

    // Two copies for each step of the shader, which has a 32 bit line width.
    const property = model.WebGPUActor.getRenderable().getProperty();
    const lineInstances = publicAPI.haveWideLines()
      ? 2 * Math.ceil(Math.fround(property.getLineWidth()))
      : 1;
    // A new count changes the time of this mapper, so it comes before the UBO.
    publicAPI.setNumberOfInstances(model.glyphInstances * lineInstances);

    publicAPI.updateUBO();
    publicAPI.updateSkinSSBO();
    // The skin or cell color SSBO of this mapper. An SSBO that an other
    // object set with setSSBO() (for example the glyph SSBO) stays.
    const internalSSBO = model._skinSSBO || model._cellColorSSBO || null;
    if (!model.SSBO || model.SSBO === model._internalSSBO) {
      model.SSBO = internalSSBO;
    }
    model._internalSSBO = internalSSBO;
  };
}

// ----------------------------------------------------------------------------
// Object factory
// ----------------------------------------------------------------------------

const DEFAULT_VALUES = {
  depthOnlyPass: false,
  selectionPass: false,
  is2D: false,
  cellArray: null,
  currentInput: null,
  cellOffset: 0,
  primitiveType: 0,
  colorTexture: null,
  _usesCellScalars: false,
  _cellColorSSBO: null,
  _internalSSBO: null,
  renderEncoder: null,
  textures: null,
  usePrimitiveIndex: false,
  // Reuse buffers and pipelines until one of their inputs changes. A subclass
  // that replaces updateBuffers must turn this off, because only the
  // updateBuffers of this class drops the pipelines of older buffers.
  comparesInputs: true,
  // The number of glyphs. Each one repeats the copies of a wide line.
  glyphInstances: 1,
};

// ----------------------------------------------------------------------------

export function extend(publicAPI, model, initialValues = {}) {
  Object.assign(model, DEFAULT_VALUES, initialValues);

  // Inheritance
  vtkWebGPUSimpleMapper.extend(publicAPI, model, initialValues);

  model.fragmentShaderTemplate = vtkWebGPUPolyDataFS;
  model.vertexShaderTemplate = vtkWebGPUPolyDataVS;

  model._tmpMat3 = mat3.identity(new Float64Array(9));

  // UBO
  model.UBO = vtkWebGPUUniformBuffer.newInstance({ label: 'mapperUBO' });
  model.UBO.addEntry('BCWCMatrix', 'mat4x4<f32>');
  model.UBO.addEntry('BCSCMatrix', 'mat4x4<f32>');
  model.UBO.addEntry('MCWCNormals', 'mat4x4<f32>');
  model.UBO.addEntry('AmbientColor', 'vec4<f32>');
  model.UBO.addEntry('AmbientColorBF', 'vec4<f32>');
  model.UBO.addEntry('DiffuseColor', 'vec4<f32>');
  model.UBO.addEntry('DiffuseColorBF', 'vec4<f32>');
  model.UBO.addEntry('EdgeColor', 'vec4<f32>');
  model.UBO.addEntry('SpecularColor', 'vec4<f32>');
  model.UBO.addEntry('SpecularColorBF', 'vec4<f32>');
  model.UBO.addEntry('AmbientIntensity', 'f32');
  model.UBO.addEntry('AmbientIntensityBF', 'f32');
  model.UBO.addEntry('DiffuseIntensity', 'f32');
  model.UBO.addEntry('DiffuseIntensityBF', 'f32');
  model.UBO.addEntry('SpecularPower', 'f32');
  model.UBO.addEntry('Roughness', 'f32');
  model.UBO.addEntry('RoughnessBF', 'f32');
  model.UBO.addEntry('Metallic', 'f32');
  model.UBO.addEntry('MetallicBF', 'f32');
  model.UBO.addEntry('Ambient', 'f32');
  model.UBO.addEntry('Normal', 'f32');
  model.UBO.addEntry('Emission', 'f32');
  model.UBO.addEntry('EmissionBF', 'f32');
  model.UBO.addEntry('NormalStrength', 'f32');
  model.UBO.addEntry('NormalStrengthBF', 'f32');
  model.UBO.addEntry('BaseIOR', 'f32');
  model.UBO.addEntry('BaseIORBF', 'f32');
  model.UBO.addEntry('SpecularIntensity', 'f32');
  model.UBO.addEntry('SpecularIntensityBF', 'f32');
  model.UBO.addEntry('LineWidth', 'f32');
  model.UBO.addEntry('Opacity', 'f32');
  model.UBO.addEntry('OpacityBF', 'f32');
  model.UBO.addEntry('ZValue', 'f32');
  model.UBO.addEntry('CoincidentFactor', 'f32');
  model.UBO.addEntry('CoincidentOffset', 'f32');
  model.UBO.addEntry('CellScalarOffset', 'u32');
  model.UBO.addEntry('PropID', 'u32');
  model.UBO.addEntry('ClipNear', 'f32');
  model.UBO.addEntry('ClipFar', 'f32');
  model.UBO.addEntry('Time', 'u32');
  // Anisotropy
  model.UBO.addEntry('Anisotropy', 'f32');
  model.UBO.addEntry('AnisotropyRotation', 'f32');
  // Clearcoat
  model.UBO.addEntry('CoatStrength', 'f32');
  model.UBO.addEntry('CoatRoughness', 'f32');
  model.UBO.addEntry('CoatColor', 'vec4<f32>');
  model.UBO.addEntry('CoatF0', 'f32');
  model.UBO.addEntry('CoatNormalStrength', 'f32');
  // Displacement
  model.UBO.addEntry('DisplacementFactor', 'f32');
  // Emissive strength
  model.UBO.addEntry('EmissiveStrength', 'f32');
  // Occlusion strength
  model.UBO.addEntry('OcclusionStrength', 'f32');
  // Transmission
  model.UBO.addEntry('Transmission', 'f32');
  // Alpha cutoff
  model.UBO.addEntry('AlphaCutoff', 'f32');
  // Volume
  model.UBO.addEntry('ThicknessFactor', 'f32');
  model.UBO.addEntry('ThicknessScale', 'f32');
  model.UBO.addEntry('AttenuationDistance', 'f32');
  model.UBO.addEntry('AttenuationColor', 'vec4<f32>');
  // Iridescence
  model.UBO.addEntry('IridescenceFactor', 'f32');
  model.UBO.addEntry('IridescenceIOR', 'f32');
  model.UBO.addEntry('IridescenceThicknessMin', 'f32');
  model.UBO.addEntry('IridescenceThicknessMax', 'f32');
  // Sheen
  model.UBO.addEntry('SheenColor', 'vec4<f32>');
  model.UBO.addEntry('SheenRoughness', 'f32');
  // Diffuse Transmission
  model.UBO.addEntry('DiffuseTransmissionFactor', 'f32');
  model.UBO.addEntry('DiffuseTransmissionColor', 'vec4<f32>');
  // Dispersion
  model.UBO.addEntry('Dispersion', 'f32');
  // KHR_materials_specular
  model.UBO.addEntry('SpecularFactor', 'f32');
  model.UBO.addEntry('SpecularColorFactor', 'vec4<f32>');
  // Negative-determinant flag: flips frontFacing interpretation in the
  // fragment shader so normals and material properties are correct when
  // the model matrix contains an odd number of reflections (negative scale).
  model.UBO.addEntry('FlipFrontFacing', 'f32');
  // Debug channel selector (0 = normal rendering, see DebugChannel enum)
  model.UBO.addEntry('DebugChannel', 'u32');
  addClipPlaneEntries(model.UBO, 'ClipPlane');
  model.UBO.addEntry('NumClipPlanes', 'u32');
  // The global id of the first cell of this cell array.
  model.UBO.addEntry('CellOffset', 'u32');
  // Coordinate shift baked into the point buffer (vertexBC = modelCoord +
  // BufferShift). Exposed so mappers that transform vertices before BCSCMatrix
  // (e.g. the glyph mapper's per instance matrix) can recover raw model coords.
  model.UBO.addEntry('BufferShift', 'vec3<f32>');

  // UV transform uniforms for KHR_texture_transform animation support.
  // Each texture type gets RS (rotation+scale) and Off (offset) as vec4.
  for (let i = 0; i < UV_TRANSFORM_KEYS.length; i++) {
    model.UBO.addEntry(`UVT_${UV_TRANSFORM_KEYS[i]}_RS`, 'vec4<f32>');
    model.UBO.addEntry(`UVT_${UV_TRANSFORM_KEYS[i]}_Off`, 'vec4<f32>');
  }
  model.uvTransformKeys = UV_TRANSFORM_KEYS;

  // Build VTK API
  macro.setGet(publicAPI, model, [
    'cellArray',
    'currentInput',
    'cellOffset',
    'is2D',
    'primitiveType',
    'renderEncoder',
  ]);

  // Cell arrays. The fragment shader reads them at the cell id of the
  // fragment.
  model.cellStorage = {
    primitiveMap: newStorageArray('cellPrimitiveMap', 'u32'),
    tcoords: newStorageArray('cellTCoords', 'f32'),
    normals: newStorageArray('cellNormals', 'u32'),
  };
  model.activeCellStorage = [];
  model.cellTCoordComponents = 0;

  model.textures = [];
  model.sourceTextures = [];
  model.texturesPending = false;
  // the parent node the WebGPU actor, renderer and render window were found from
  model.contextParent = null;
  model.textureInputs = { current: [], next: [] };
  model.vertexInputs = { current: [], next: [] };
  // what the cell color SSBO was made from, see updateCellScalarSSBO
  model.cellColorInputs = [];
  model.inputMTime = undefined;
  // the properties and the selector the material values of the UBO come from
  model.uboProperty = null;
  model.uboBackfaceProperty = null;
  model._uboSelector = null;
  // the last draw, repeated while prepareToDraw reuses everything
  model.drawRecord = null;
  model.drawRecordAllowed = false;
  // render encoder -> what was prepared for it, see getEncoderState
  model.encoderStates = new WeakMap();
  model.clipPlanes = Array.from({ length: MAX_CLIPPING_PLANES }, () => [
    0.0, 0.0, 0.0, 0.0,
  ]);

  // Object methods
  vtkWebGPUCellArrayMapper(publicAPI, model);
}

// ----------------------------------------------------------------------------

export const newInstance = macro.newInstance(
  extend,
  'vtkWebGPUCellArrayMapper'
);

// ----------------------------------------------------------------------------

export default { newInstance, extend };
