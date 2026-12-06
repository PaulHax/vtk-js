import { vec3, mat4 } from 'gl-matrix';
import * as macro from 'vtk.js/Sources/macros';
import * as vtkMath from 'vtk.js/Sources/Common/Core/Math';
import vtkViewNode from 'vtk.js/Sources/Rendering/SceneGraph/ViewNode';
import vtkWebGPUBackground from 'vtk.js/Sources/Rendering/WebGPU/Background';
import vtkWebGPUBindGroup from 'vtk.js/Sources/Rendering/WebGPU/BindGroup';
import vtkWebGPUStorageBuffer from 'vtk.js/Sources/Rendering/WebGPU/StorageBuffer';
import vtkWebGPUUniformBuffer from 'vtk.js/Sources/Rendering/WebGPU/UniformBuffer';

import { registerOverride } from 'vtk.js/Sources/Rendering/WebGPU/ViewNodeFactory';
import {
  getSlowPathCount,
  isVerifyingChanges,
  throwMissedChange,
} from 'vtk.js/Sources/Rendering/WebGPU/Helpers/ChangeWatcher';

const { vtkDebugMacro } = macro;

// Light type index gives either 0, 1, or 2 which indicates what type of light there is.
// While technically, there are only spot and directional lights, within the CellArrayMapper
// there is a third, positional light. It is technically just a variant of a spot light with
// a cone angle of 90 or above, however certain calculations can be skipped if it is treated
// separately.
// The mappings are shown below:
// 0 -> positional light
// 1 -> directional light
// 2 -> spot light
function getLightTypeIndex(light) {
  if (light.getPositional()) {
    if (light.getConeAngle() >= 90) {
      return 0;
    }
    return 2;
  }
  return 1;
}

// Draw keys are unique across renderers and encoders.
let lastDrawKey = 0;

// The passes in which an actor whose state is unchanged is not traversed.
const RETAINED_OPERATIONS = new Set([
  'buildPass',
  'queryPass',
  'cameraPass',
  'opaquePass',
]);

function updateValue(values, index, value) {
  if (values[index] === value) {
    return false;
  }
  values[index] = value;
  return true;
}

// ----------------------------------------------------------------------------
// vtkWebGPURenderer methods
// ----------------------------------------------------------------------------
/* eslint-disable no-bitwise */

function vtkWebGPURenderer(publicAPI, model) {
  // Set our className
  model.classHierarchy.push('vtkWebGPURenderer');

  // Builds myself.
  publicAPI.buildPass = (prepass) => {
    if (prepass) {
      if (!model.renderable) {
        return;
      }

      model.camera = model.renderable.getActiveCamera();

      model.renderable.updateLightGeometry();
      publicAPI.updateLights();
      if (!arePropsUnchanged()) {
        updatePropNodes();
      } else if (isVerifyingChanges()) {
        const children = model.children.slice();
        updatePropNodes();
        if (
          children.length !== model.children.length ||
          children.some((child, i) => child !== model.children[i])
        ) {
          throwMissedChange('The props of a renderer');
        }
      }

      model.webgpuCamera = publicAPI.getViewNodeFor(
        model.camera,
        model.webgpuCamera
      );
      publicAPI.updateStabilizedMatrix();
    }
  };

  function updatePropNodes() {
    publicAPI.prepareNodes();
    publicAPI.addMissingNode(model.camera);
    // Translucent passes that composite in submission order follow the
    // renderer's prop order.
    const props = model.renderable.getViewPropsWithNestedProps();
    publicAPI.addMissingNodes(props, true);
    publicAPI.removeUnusedNodes();
    // Adding and removing props replaces the prop array or changes its
    // length without modifying the renderer. Nested props and the layers
    // of 2D actors change without either, so with those the nodes are
    // updated in every frame.
    const viewProps = model.renderable.getViewProps();
    model.nodeProps = viewProps;
    model.nodePropCount = viewProps.length;
    model.nodeCamera = model.camera;
    model.nodePropsFlat = props.length === viewProps.length;
    for (let i = 0; i < viewProps.length && model.nodePropsFlat; i++) {
      const actors2D = viewProps[i].getActors2D?.();
      model.nodePropsFlat =
        !viewProps[i].getNestedProps?.()?.length &&
        !(actors2D && (!Array.isArray(actors2D) || actors2D.length));
    }
  }

  function arePropsUnchanged() {
    const viewProps = model.renderable.getViewProps();
    return (
      model.nodePropsFlat &&
      viewProps === model.nodeProps &&
      viewProps.length === model.nodePropCount &&
      model.camera === model.nodeCamera
    );
  }

  // Actors whose state is unchanged handle the retained passes themselves,
  // without traversing their mapper nodes. When verifying, they are
  // traversed anyway and must not rebuild anything.
  publicAPI.traverse = (renderPass) => {
    const traverseOperation = renderPass.getTraverseOperation();
    const customTraverse = publicAPI[traverseOperation];
    if (customTraverse) {
      customTraverse(renderPass);
      return;
    }
    const operation = renderPass.getOperation();
    const retaining = RETAINED_OPERATIONS.has(operation) && !model.selector;
    const verifying = isVerifyingChanges();
    publicAPI.apply(renderPass, true);
    const children = model.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (!retaining || !child.traverseRetained) {
        child.traverse(renderPass);
      } else if (!verifying) {
        if (!child.traverseRetained(renderPass, operation)) {
          child.traverse(renderPass);
        }
      } else if (child.isRetained(renderPass, operation)) {
        const slowPaths = getSlowPathCount();
        child.traverse(renderPass);
        if (getSlowPathCount() !== slowPaths) {
          throwMissedChange('An actor drawn from its retained state');
        }
      } else {
        child.traverse(renderPass);
      }
    }
    publicAPI.apply(renderPass, false);
  };

  publicAPI.updateStabilizedMatrix = () => {
    // This method is designed to help with floating point
    // issues when rendering datasets that push the limits of
    // resolutions on float.
    //
    // One of the most common cases is when the dataset is located far
    // away from the origin relative to the clipping range we are looking
    // at. For that case we want to perform the floating point sensitive
    // multiplications on the CPU in double. To this end we want the
    // vertex rendering ops to look something like
    //
    // Compute shifted points and load those into the VBO
    // pointCoordsSC = WorldToStabilizedMatrix * pointCoords;
    //
    // In the vertex shader do the following
    // positionVC = StabilizedToDeviceMatrix * ModelToStabilizedMatrix*vertexIn;
    //
    // We use two matrices because it is expensive to change the
    // WorldToStabilized matrix as we have to reupload all pointCoords
    // So that matrix (MCSCMatrix) is fairly static, the Stabilized to
    // Device matrix is the one that gets updated every time the camera
    // changes.
    //
    // The basic idea is that we should translate the data so that
    // when the center of the view frustum moves a lot
    // we recenter it. The center of the view frustum is roughly
    // camPos + dirOfProj*(far + near)*0.5
    const clipRange = model.camera.getClippingRange();
    const pos = model.camera.getPositionByReference();
    const dop = model.camera.getDirectionOfProjectionByReference();
    const center = [];
    const offset = [];
    vec3.scale(offset, dop, 0.5 * (clipRange[0] + clipRange[1]));
    vec3.add(center, pos, offset);
    vec3.sub(offset, center, model.stabilizedCenter);
    const length = vec3.len(offset);
    if (length / (clipRange[1] - clipRange[0]) > model.recenterThreshold) {
      model.stabilizedCenter = center;
      model.stabilizedTime.modified();
    }
  };

  publicAPI.updateLights = () => {
    let count = 0;

    const lights = model.renderable.getLightsByReference();
    for (let index = 0; index < lights.length; ++index) {
      if (lights[index].getSwitch() > 0.0) {
        count++;
      }
    }

    if (!count) {
      vtkDebugMacro('No lights are on, creating one.');
      model.renderable.createLight();
    }

    return count;
  };

  publicAPI.updateUBO = () => {
    // make sure the data is up to date
    // has the camera changed?
    const utime = model.UBO.getSendTime();
    if (
      model._parent.getMTime() > utime ||
      publicAPI.getMTime() > utime ||
      model.camera.getMTime() > utime ||
      model.renderable.getMTime() > utime
    ) {
      const keyMats = model.webgpuCamera.getKeyMatrices(publicAPI);
      model.UBO.setArray('WCVCMatrix', keyMats.wcvc);
      model.UBO.setArray('SCPCMatrix', keyMats.scpc);
      model.UBO.setArray('PCSCMatrix', keyMats.pcsc);
      model.UBO.setArray('SCVCMatrix', keyMats.scvc);
      model.UBO.setArray('VCPCMatrix', keyMats.vcpc);
      model.UBO.setArray('WCVCNormals', keyMats.normalMatrix);
      model.UBO.setValue(
        'LightCount',
        model.renderable.getLights().filter((light) => light.getSwitch() > 0)
          .length
      );
      model.UBO.setValue(
        'MaxEnvironmentMipLevel',
        model.renderable.getEnvironmentTexture()?.getMipLevel()
      );
      model.UBO.setValue(
        'BackgroundDiffuseStrength',
        model.renderable.getEnvironmentTextureDiffuseStrength()
      );
      model.UBO.setValue(
        'BackgroundSpecularStrength',
        model.renderable.getEnvironmentTextureSpecularStrength()
      );

      const tsize = publicAPI.getYInvertedTiledSizeAndOrigin();
      model.UBO.setArray('viewportSize', [tsize.usize, tsize.vsize]);
      model.UBO.setArray('viewportOrigin', [
        tsize.lowerLeftU,
        tsize.lowerLeftV,
      ]);
      model.UBO.setValue(
        'cameraParallel',
        model.camera.getParallelProjection()
      );

      const device = model._parent.getDevice();
      model.UBO.sendIfNeeded(device);
    }
  };

  publicAPI.updateSSBO = () => {
    const lights = model.renderable
      .getLights()
      .filter((light) => light.getSwitch() > 0);
    const keyMats = model.webgpuCamera.getKeyMatrices(publicAPI);

    let lightTimeString = `${model.renderable.getMTime()}`;
    for (let i = 0; i < lights.length; i++) {
      lightTimeString += lights[i].getMTime();
    }

    if (lightTimeString !== model.lightTimeString) {
      const lightPosArray = new Float32Array(lights.length * 4);
      const lightDirArray = new Float32Array(lights.length * 4);
      const lightColorArray = new Float32Array(lights.length * 4);
      const lightTypeArray = new Float32Array(lights.length * 4);
      const lightAttenuationArray = new Float32Array(lights.length * 4);

      for (let i = 0; i < lights.length; i++) {
        const offset = i * 4;

        // Position
        const viewCoordinatePosition = lights[i].getPosition();
        vec3.transformMat4(
          viewCoordinatePosition,
          viewCoordinatePosition,
          keyMats.wcvc
        );
        // viewCoordinatePosition
        lightPosArray[offset] = viewCoordinatePosition[0];
        lightPosArray[offset + 1] = viewCoordinatePosition[1];
        lightPosArray[offset + 2] = viewCoordinatePosition[2];
        lightPosArray[offset + 3] = 0;

        // Rotation (All are negative to correct for -Z being forward)
        lightDirArray[offset] = -lights[i].getDirection()[0];
        lightDirArray[offset + 1] = -lights[i].getDirection()[1];
        lightDirArray[offset + 2] = -lights[i].getDirection()[2];
        lightDirArray[offset + 3] = 0;

        // Color
        lightColorArray[offset] = lights[i].getColor()[0];
        lightColorArray[offset + 1] = lights[i].getColor()[1];
        lightColorArray[offset + 2] = lights[i].getColor()[2];
        lightColorArray[offset + 3] = lights[i].getIntensity() * 5; // arbitrary multiplication to fix the dullness of low value PBR lights

        // Type
        lightTypeArray[offset] = getLightTypeIndex(lights[i]); // Type
        lightTypeArray[offset + 1] = Math.cos(
          vtkMath.radiansFromDegrees(lights[i].getConeAngle())
        ); // Inner Phi, should probably do some check on these to make sure they dont excede limits
        lightTypeArray[offset + 2] = Math.cos(
          vtkMath.radiansFromDegrees(
            lights[i].getConeAngle() + lights[i].getConeFalloff()
          )
        ); // Outer Phi
        lightTypeArray[offset + 3] = 0;

        const attenuation = lights[i].getAttenuationValues();
        lightAttenuationArray[offset] = attenuation[0];
        lightAttenuationArray[offset + 1] = attenuation[1];
        lightAttenuationArray[offset + 2] = attenuation[2];
        lightAttenuationArray[offset + 3] = lights[i].getExponent();
      }

      // Im not sure how correct this is, but this is what the example does
      // https://kitware.github.io/vtk-js/api/Rendering_WebGPU_VolumePassFSQ.html
      // A buffer for as many lights is written in place, which keeps the
      // bind group of the renderer while the camera moves the lights.
      if (model.SSBOLightCount !== lights.length) {
        model.SSBO.clearData();
        model.SSBO.setNumberOfInstances(lights.length);

        model.SSBO.addEntry('LightPos', 'vec4<f32>'); // Position
        model.SSBO.addEntry('LightDir', 'vec4<f32>'); // Direction
        model.SSBO.addEntry('LightColor', 'vec4<f32>'); // Color (r, g, b, intensity)
        model.SSBO.addEntry('LightData', 'vec4<f32>'); // Other data (type, etc, etc, etc)
        model.SSBO.addEntry('LightAttenuation', 'vec4<f32>');
        model.SSBOLightCount = lights.length;
      }

      model.SSBO.setAllInstancesFromArray('LightPos', lightPosArray);
      model.SSBO.setAllInstancesFromArray('LightDir', lightDirArray);
      model.SSBO.setAllInstancesFromArray('LightColor', lightColorArray);
      model.SSBO.setAllInstancesFromArray('LightData', lightTypeArray);
      model.SSBO.setAllInstancesFromArray(
        'LightAttenuation',
        lightAttenuationArray
      );

      const device = model._parent.getDevice();
      model.SSBO.send(device);
    }

    model.lightTimeString = lightTimeString;
  };

  publicAPI.scissorAndViewport = (encoder) => {
    const tsize = publicAPI.getYInvertedTiledSizeAndOrigin();
    encoder
      .getHandle()
      .setViewport(
        tsize.lowerLeftU,
        tsize.lowerLeftV,
        tsize.usize,
        tsize.vsize,
        0.0,
        1.0
      );
    // set scissor
    encoder
      .getHandle()
      .setScissorRect(
        tsize.lowerLeftU,
        tsize.lowerLeftV,
        tsize.usize,
        tsize.vsize
      );
  };

  // The render bundles of the opaque draws of this renderer with this
  // encoder. Draws bind the bind group of the renderer as well, so a new
  // one records the bundles again.
  function getDrawBundles(renderEncoder) {
    let bundles = model.drawBundles.get(renderEncoder);
    if (!bundles) {
      bundles = { base: null, chunksBase: null, chunks: new Map() };
      model.drawBundles.set(renderEncoder, bundles);
    }
    bundles.base = model.bindGroup.getBindGroup(model._parent.getDevice());
    return bundles;
  }

  publicAPI.bindUBO = (renderEncoder) => {
    renderEncoder.activateBindGroup(model.bindGroup);
  };

  // Renders myself
  publicAPI.opaquePass = (prepass) => {
    if (prepass) {
      model.renderEncoder.begin(model._parent.getCommandEncoder());
      publicAPI.updateUBO();
      publicAPI.updateSSBO();
      beginDrawKeyPass();
    } else {
      endDrawKeyPass();
      publicAPI.scissorAndViewport(model.renderEncoder);
      publicAPI.clear();
      if (!model.selector) {
        model.renderEncoder.setDrawBundles(getDrawBundles(model.renderEncoder));
      }
      model.renderEncoder.end();
    }
  };

  // Within one pass of the renderer nothing that the draw key reads
  // changes, so it is read once for the encoder of the pass.
  function beginDrawKeyPass() {
    model.passEncoder = null;
    model.passDrawKey = publicAPI.getDrawKey(model.renderEncoder);
    model.passEncoder = model.renderEncoder;
  }

  function endDrawKeyPass() {
    model.passEncoder = null;
  }

  publicAPI.zBufferPass = (prepass) => {
    if (prepass) {
      model.renderEncoder.begin(model._parent.getCommandEncoder());
      publicAPI.updateUBO();
      publicAPI.updateSSBO();
      beginDrawKeyPass();
    } else {
      endDrawKeyPass();
      publicAPI.scissorAndViewport(model.renderEncoder);
      model.renderEncoder.end();
    }
  };

  publicAPI.opaqueZBufferPass = (prepass) => publicAPI.zBufferPass(prepass);

  publicAPI.clear = () => {
    if (model.renderable.getTransparent() || model.suppressClear) {
      return;
    }
    model.background.render(model.renderEncoder, publicAPI);
  };

  publicAPI.translucentPass = (prepass) => {
    if (prepass) {
      model.renderEncoder.begin(model._parent.getCommandEncoder());
      beginDrawKeyPass();
    } else {
      endDrawKeyPass();
      publicAPI.scissorAndViewport(model.renderEncoder);
      model.renderEncoder.end();
    }
  };

  publicAPI.volumeDepthRangePass = (prepass) => {
    if (prepass) {
      model.renderEncoder.begin(model._parent.getCommandEncoder());
    } else {
      // The ray cast uses a normalized full canvas target before compositing into
      // the renderer viewport, so its depth bounds must use the same coordinates.
      // The bounds shader maps opaque depth reads back into the renderer viewport.
      const size = model._parent.getSizeByReference();
      model.renderEncoder
        .getHandle()
        .setViewport(0, 0, size[0], size[1], 0.0, 1.0);
      model.renderEncoder.getHandle().setScissorRect(0, 0, size[0], size[1]);
      model.renderEncoder.end();
    }
  };

  publicAPI.getAspectRatio = () => {
    const size = model._parent.getSizeByReference();
    const viewport = model.renderable.getViewportByReference();
    return (
      (size[0] * (viewport[2] - viewport[0])) /
      ((viewport[3] - viewport[1]) * size[1])
    );
  };

  publicAPI.convertToOpenGLDepth = (val) =>
    model.webgpuCamera.convertToOpenGLDepth(val);

  publicAPI.getYInvertedTiledSizeAndOrigin = () => {
    const res = publicAPI.getTiledSizeAndOrigin();
    const size = model._parent.getSizeByReference();
    res.lowerLeftV = size[1] - res.vsize - res.lowerLeftV;
    return res;
  };

  publicAPI.getTiledSizeAndOrigin = () => {
    const vport = model.renderable.getViewportByReference();

    // if there is no window assume 0 1
    const tileViewPort = [0.0, 0.0, 1.0, 1.0];

    // find the lower left corner of the viewport, taking into account the
    // lower left boundary of this tile
    const vpu = vport[0] - tileViewPort[0];
    const vpv = vport[1] - tileViewPort[1];

    // store the result as a pixel value
    const ndvp = model._parent.normalizedDisplayToDisplay(vpu, vpv);
    const lowerLeftU = Math.round(ndvp[0]);
    const lowerLeftV = Math.round(ndvp[1]);

    // find the upper right corner of the viewport, taking into account the
    // lower left boundary of this tile
    const vpu2 = vport[2] - tileViewPort[0];
    const vpv2 = vport[3] - tileViewPort[1];
    const ndvp2 = model._parent.normalizedDisplayToDisplay(vpu2, vpv2);

    // now compute the size of the intersection of the viewport with the
    // current tile
    let usize = Math.round(ndvp2[0]) - lowerLeftU;
    let vsize = Math.round(ndvp2[1]) - lowerLeftV;

    if (usize < 0) {
      usize = 0;
    }
    if (vsize < 0) {
      vsize = 0;
    }

    return { usize, vsize, lowerLeftU, lowerLeftV };
  };

  publicAPI.getPropFromID = (id) => {
    for (let i = 0; i < model.children.length; i++) {
      const res = model.children[i].getPropID
        ? model.children[i].getPropID()
        : -1;
      if (res === id) {
        return model.children[i];
      }
    }
    return null;
  };

  publicAPI.getStabilizedTime = () => model.stabilizedTime.getMTime();

  // A number, for one render encoder, that changes whenever something
  // renderer wide that a mapper prepares its draw from changes: the
  // stabilized center, the encoder configuration, the device, the opaque
  // color texture, the selector and the environment texture.
  publicAPI.getDrawKey = (renderEncoder) => {
    if (renderEncoder === model.passEncoder) {
      return model.passDrawKey;
    }
    let entry = model.drawKeys.get(renderEncoder);
    if (!entry) {
      entry = { values: [], key: 0 };
      model.drawKeys.set(renderEncoder, entry);
    }
    const values = entry.values;
    const opaqueView = model.opaqueColorTextureView;
    const selector = model.selector;
    let changed = updateValue(values, 0, model.stabilizedTime.getMTime());
    changed =
      updateValue(values, 1, renderEncoder.getPipelineHash()) || changed;
    changed = updateValue(values, 2, model._parent?.getDevice()) || changed;
    changed = updateValue(values, 3, opaqueView) || changed;
    changed = updateValue(values, 4, opaqueView?.getTexture()) || changed;
    changed = updateValue(values, 5, selector) || changed;
    changed =
      updateValue(values, 6, selector?.getFieldAssociation()) || changed;
    changed =
      updateValue(values, 7, model.renderable.getEnvironmentTexture?.()) ||
      changed;
    if (changed) {
      lastDrawKey++;
      entry.key = lastDrawKey;
    }
    return entry.key;
  };

  publicAPI.releaseGraphicsResources = () => {
    if (model.selector !== null) {
      model.selector.releaseGraphicsResources();
    }
    model.clearFSQ?.releaseGraphicsResources?.();
    model.clearFSQ = null;
    model.bindGroup.releaseGraphicsResources?.();
    model.UBO.releaseGraphicsResources?.();
    model.SSBO.releaseGraphicsResources?.();
    model.SSBOLightCount = null;
    model.renderEncoder = null;
    model.drawBundles = new WeakMap();
    model.background.releaseGraphicsResources();
    model.backgroundTexLoaded = false;
  };
}

// ----------------------------------------------------------------------------
// Object factory
// ----------------------------------------------------------------------------

const DEFAULT_VALUES = {
  bindGroup: null,
  selector: null,
  renderEncoder: null,
  // The view on the color texture that the opaque pass writes.
  // The translucent pass sets this view before it processes this renderer.
  // The view then stays available for the remainder of the frame.
  // Transmissive actors read this view to get the color behind them.
  // Refraction needs the color that is already on the screen.
  // A fragment cannot read the attachment that it writes to.
  // The value is null while the opaque pass runs.
  // Thus a value that is not null also tells a mapper two things.
  // The background is available, and the mapper can build the transmission
  // code path.
  opaqueColorTextureView: null,
  recenterThreshold: 20.0,
  suppressClear: false,
  stabilizedCenter: [0.0, 0.0, 0.0],
};

// ----------------------------------------------------------------------------

export function extend(publicAPI, model, initialValues = {}) {
  Object.assign(model, DEFAULT_VALUES, initialValues);

  // Inheritance
  vtkViewNode.extend(publicAPI, model, initialValues);

  // UBO
  model.UBO = vtkWebGPUUniformBuffer.newInstance({ label: 'rendererUBO' });
  model.UBO.addEntry('WCVCMatrix', 'mat4x4<f32>');
  model.UBO.addEntry('SCPCMatrix', 'mat4x4<f32>');
  model.UBO.addEntry('PCSCMatrix', 'mat4x4<f32>');
  model.UBO.addEntry('SCVCMatrix', 'mat4x4<f32>');
  model.UBO.addEntry('VCPCMatrix', 'mat4x4<f32>');
  model.UBO.addEntry('WCVCNormals', 'mat4x4<f32>');
  model.UBO.addEntry('viewportSize', 'vec2<f32>');
  model.UBO.addEntry('viewportOrigin', 'vec2<f32>');
  model.UBO.addEntry('LightCount', 'i32');
  model.UBO.addEntry('MaxEnvironmentMipLevel', 'f32');
  model.UBO.addEntry('BackgroundDiffuseStrength', 'f32');
  model.UBO.addEntry('BackgroundSpecularStrength', 'f32');
  model.UBO.addEntry('cameraParallel', 'u32');

  // SSBO (Light data)
  model.SSBO = vtkWebGPUStorageBuffer.newInstance({
    label: 'rendererLightSSBO',
  });
  model.lightTimeString = '';

  model.bindGroup = vtkWebGPUBindGroup.newInstance({ label: 'rendererBG' });
  model.bindGroup.setBindables([model.UBO, model.SSBO]);
  model.background = vtkWebGPUBackground.newInstance();

  model.tmpMat4 = mat4.identity(new Float64Array(16));

  model.stabilizedTime = {};
  macro.obj(model.stabilizedTime, { mtime: 0 });

  // render encoder -> renderer wide draw inputs and their key
  model.drawKeys = new WeakMap();
  // render encoder -> render bundle of the opaque pass
  model.drawBundles = new WeakMap();
  // the number of lights the storage buffer was laid out for
  model.SSBOLightCount = null;
  // the encoder of the current pass and its draw key
  model.passEncoder = null;
  model.passDrawKey = 0;
  // the props and camera that the child nodes were last made for
  model.nodeProps = null;
  model.nodePropCount = 0;
  model.nodeCamera = null;
  model.nodePropsFlat = false;

  // Build VTK API
  macro.get(publicAPI, model, ['bindGroup', 'stabilizedTime']);
  macro.getArray(publicAPI, model, ['stabilizedCenter']);
  macro.setGet(publicAPI, model, [
    'renderEncoder',
    'opaqueColorTextureView',
    'selector',
    'suppressClear',
    'UBO',
  ]);

  // Object methods
  vtkWebGPURenderer(publicAPI, model);
}

// ----------------------------------------------------------------------------

export const newInstance = macro.newInstance(extend, 'vtkWebGPURenderer');

// ----------------------------------------------------------------------------

export default { newInstance, extend };

// Register ourself to WebGPU backend if imported
registerOverride('vtkRenderer', newInstance);
