import { vec3, mat4 } from 'gl-matrix';
import * as macro from 'vtk.js/Sources/macros';
import * as vtkMath from 'vtk.js/Sources/Common/Core/Math';
import vtkViewNode from 'vtk.js/Sources/Rendering/SceneGraph/ViewNode';
import vtkWebGPUBackground from 'vtk.js/Sources/Rendering/WebGPU/Background';
import vtkWebGPUBindGroup from 'vtk.js/Sources/Rendering/WebGPU/BindGroup';
import vtkWebGPUStorageBuffer from 'vtk.js/Sources/Rendering/WebGPU/StorageBuffer';
import vtkWebGPUUniformBuffer from 'vtk.js/Sources/Rendering/WebGPU/UniformBuffer';

import { registerOverride } from 'vtk.js/Sources/Rendering/WebGPU/ViewNodeFactory';

const { vtkDebugMacro } = macro;

// The whole render target pixels, first and count, that show `size` canvas
// pixels from `start` on. An edge that two renderers share rounds to the same
// pixel for both, and even the thinnest renderer covers one pixel.
function scaledSpan(start, size, scale, canvasSize) {
  const pixels = Math.round(canvasSize * scale);
  const first = Math.min(Math.round(start * scale), Math.max(0, pixels - 1));
  if (size === 0) {
    return [first, 0];
  }
  const end = Math.max(first + 1, Math.round((start + size) * scale));
  return [first, end - first];
}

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

// ----------------------------------------------------------------------------
// vtkWebGPURenderer methods
// ----------------------------------------------------------------------------
/* eslint-disable no-bitwise */

function vtkWebGPURenderer(publicAPI, model) {
  // Set our className
  model.classHierarchy.push('vtkWebGPURenderer');

  // the number of lights the storage buffer is laid out for
  let ssboLightCount;

  // the uniform buffer and the values that setImageUniforms() wrote last
  let imageUniforms = [];

  // Builds myself.
  publicAPI.buildPass = (prepass) => {
    if (prepass) {
      if (!model.renderable || model.renderable.isDeleted()) {
        return;
      }

      model.camera = model.renderable.getActiveCamera();

      model.renderable.updateLightGeometry();
      publicAPI.updateLights();
      publicAPI.prepareNodes();
      publicAPI.addMissingNode(model.camera);
      // Passes draw props in child order, which must match the renderer prop order.
      publicAPI.addMissingNodes(
        model.renderable.getViewPropsWithNestedProps(),
        true
      );
      publicAPI.removeUnusedNodes();

      model.webgpuCamera = publicAPI.getViewNodeFor(
        model.camera,
        model.webgpuCamera
      );
      publicAPI.updateStabilizedMatrix();
    }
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

  // Sets the uniforms for the part of the render target that shows the
  // renderer, and returns whether they changed.
  const setImageUniforms = () => {
    const renderScale = publicAPI.getRenderScale();
    const image = publicAPI.getScaledYInvertedTiledSizeAndOrigin();
    const origin = [image.lowerLeftU, image.lowerLeftV];
    const size = [image.usize, image.vsize];
    const values = [model.UBO, ...renderScale, ...origin, ...size];
    if (values.every((value, i) => value === imageUniforms[i])) {
      return false;
    }
    imageUniforms = values;
    model.UBO.setArray('renderScale', renderScale);
    model.UBO.setArray('imageOrigin', origin);
    model.UBO.setArray('imageSize', size);
    return true;
  };

  publicAPI.updateUBO = () => {
    // make sure the data is up to date
    // has the camera changed?
    const utime = model.UBO.getSendTime();
    const isImageChanged = setImageUniforms();
    if (
      isImageChanged ||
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
      lightTimeString += `,${lights[i].getMTime()}`;
    }

    if (lightTimeString !== model.lightTimeString) {
      const lightPosArray = new Float32Array(lights.length * 4);
      const lightDirArray = new Float32Array(lights.length * 4);
      const lightColorArray = new Float32Array(lights.length * 4);
      const lightTypeArray = new Float32Array(lights.length * 4);
      const lightAttenuationArray = new Float32Array(lights.length * 4);

      // Shared by the lights. Plain arrays keep double precision.
      const position = [];
      const direction = [];

      for (let i = 0; i < lights.length; i++) {
        const offset = i * 4;

        if (
          lights[i].lightTypeIsHeadLight() ||
          !lights[i].getTransformMatrix()
        ) {
          // A headlight is where the camera is, even with a matrix that it got
          // as a light of another type.
          vec3.copy(position, lights[i].getPosition());
          vec3.negate(direction, lights[i].getDirection());
        } else {
          // The transformed getters return the same vector, so copy the first
          vec3.copy(position, lights[i].getTransformedPosition());
          vec3.subtract(
            direction,
            position,
            lights[i].getTransformedFocalPoint()
          );
        }
        vec3.normalize(direction, direction);

        // View coordinate position
        vec3.transformMat4(position, position, keyMats.wcvc);
        lightPosArray[offset] = position[0];
        lightPosArray[offset + 1] = position[1];
        lightPosArray[offset + 2] = position[2];
        lightPosArray[offset + 3] = 0;

        // World unit vector from the focal point to the light
        lightDirArray[offset] = direction[0];
        lightDirArray[offset + 1] = direction[1];
        lightDirArray[offset + 2] = direction[2];
        lightDirArray[offset + 3] = 0;

        // Color
        const color = lights[i].getColor();
        lightColorArray[offset] = color[0];
        lightColorArray[offset + 1] = color[1];
        lightColorArray[offset + 2] = color[2];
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
      // Lay out only when the light count changes. Writing in place keeps
      // the buffer and the renderer bind group while the camera moves lights.
      if (ssboLightCount !== lights.length) {
        model.SSBO.clearData();
        model.SSBO.setNumberOfInstances(lights.length);

        model.SSBO.addEntry('LightPos', 'vec4<f32>'); // Position
        model.SSBO.addEntry('LightDir', 'vec4<f32>'); // Direction
        model.SSBO.addEntry('LightColor', 'vec4<f32>'); // Color (r, g, b, intensity)
        model.SSBO.addEntry('LightData', 'vec4<f32>'); // Other data (type, etc, etc, etc)
        model.SSBO.addEntry('LightAttenuation', 'vec4<f32>');
        ssboLightCount = lights.length;

        // A light switch modifies only the light, so updateUBO misses it
        model.UBO.setValue('LightCount', lights.length);
        model.UBO.sendIfNeeded(model._parent.getDevice());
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

  // The fraction of the canvas, per axis, that the passes in progress render
  // into: [1, 1] except inside a forward pass that reduces its image.
  publicAPI.getRenderScale = () =>
    model._parent?.getActiveRenderScale?.() ?? [1, 1];

  // The viewport in render target pixels. Sizes in canvas pixels, such as
  // the viewportSize uniform, are unchanged by the render scale.
  publicAPI.getScaledYInvertedTiledSizeAndOrigin = () => {
    const tsize = publicAPI.getYInvertedTiledSizeAndOrigin();
    const [scaleX, scaleY] = publicAPI.getRenderScale();
    const [width, height] = model._parent.getSizeByReference();
    const [lowerLeftU, usize] = scaledSpan(
      tsize.lowerLeftU,
      tsize.usize,
      scaleX,
      width
    );
    const [lowerLeftV, vsize] = scaledSpan(
      tsize.lowerLeftV,
      tsize.vsize,
      scaleY,
      height
    );
    return { usize, vsize, lowerLeftU, lowerLeftV };
  };

  publicAPI.scissorAndViewport = (encoder) => {
    const tsize = publicAPI.getScaledYInvertedTiledSizeAndOrigin();
    // An application can give an object that has only getHandle().
    const pass = encoder.setViewport ? encoder : encoder.getHandle();
    pass.setViewport(
      tsize.lowerLeftU,
      tsize.lowerLeftV,
      tsize.usize,
      tsize.vsize,
      0.0,
      1.0
    );
    pass.setScissorRect(
      tsize.lowerLeftU,
      tsize.lowerLeftV,
      tsize.usize,
      tsize.vsize
    );
  };

  publicAPI.bindUBO = (renderEncoder) => {
    renderEncoder.activateBindGroup(model.bindGroup);
  };

  const updateBuffers = () => {
    publicAPI.updateUBO();
    // An updateUBO() of an application need not know the image uniforms.
    if (setImageUniforms()) {
      model.UBO.sendIfNeeded(model._parent.getDevice());
    }
    publicAPI.updateSSBO();
  };

  // Renders myself
  publicAPI.opaquePass = (prepass) => {
    if (prepass) {
      model.renderEncoder.begin(model._parent.getCommandEncoder());
      updateBuffers();
    } else {
      publicAPI.scissorAndViewport(model.renderEncoder);
      publicAPI.clear();
      model.renderEncoder.end();
    }
  };

  publicAPI.zBufferPass = (prepass) => {
    if (prepass) {
      model.renderEncoder.begin(model._parent.getCommandEncoder());
      updateBuffers();
    } else {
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
    } else {
      publicAPI.scissorAndViewport(model.renderEncoder);
      model.renderEncoder.end();
    }
  };

  publicAPI.volumeDepthRangePass = (prepass) => {
    // The ray cast uses a normalized full canvas target before compositing into
    // the renderer viewport, so its depth bounds cover the full target too.
    // The bounds shader maps opaque depth reads back into the renderer viewport.
    if (prepass) {
      model.renderEncoder.begin(model._parent.getCommandEncoder());
    } else {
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

  publicAPI.releaseGraphicsResources = () => {
    if (model.selector !== null) {
      model.selector.releaseGraphicsResources();
    }
    model.clearFSQ?.releaseGraphicsResources?.();
    model.clearFSQ = null;
    model.background.releaseGraphicsResources();
    model.bindGroup.releaseGraphicsResources?.();
    model.UBO.releaseGraphicsResources?.();
    model.SSBO.releaseGraphicsResources?.();
    ssboLightCount = null;
    model.renderEncoder = null;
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
  // Render target pixels per canvas pixel, see getRenderScale.
  model.UBO.addEntry('renderScale', 'vec2<f32>');
  // The render target pixels of this renderer, which show its viewport.
  model.UBO.addEntry('imageOrigin', 'vec2<f32>');
  model.UBO.addEntry('imageSize', 'vec2<f32>');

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
