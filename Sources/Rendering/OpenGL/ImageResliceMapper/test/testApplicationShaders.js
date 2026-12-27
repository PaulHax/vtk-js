import { it, expect, onTestFinished } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import {
  createTrackedRenderView,
  readCenterPixel,
} from 'vtk.js/Sources/Testing/renderTestUtils';
import * as macro from 'vtk.js/Sources/macros';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkPlane from 'vtk.js/Sources/Common/DataModel/Plane';
import vtkImageResliceMapper from 'vtk.js/Sources/Rendering/Core/ImageResliceMapper';
import { SlabTypes } from 'vtk.js/Sources/Rendering/Core/ImageResliceMapper/Constants';
import vtkImageSlice from 'vtk.js/Sources/Rendering/Core/ImageSlice';
import vtkForwardPass from 'vtk.js/Sources/Rendering/OpenGL/ForwardPass';
import vtkOpenGLImageResliceMapper from 'vtk.js/Sources/Rendering/OpenGL/ImageResliceMapper';
import vtkRenderPass from 'vtk.js/Sources/Rendering/SceneGraph/RenderPass';
import vtkOrderIndependentTranslucentPass from 'vtk.js/Sources/Rendering/OpenGL/OrderIndependentTranslucentPass';
import { registerOverride } from 'vtk.js/Sources/Rendering/OpenGL/ViewNodeFactory';

const SIZE = 16;
const IMPLEMENTATION = '//VTK::RenderPassFragmentShader::Impl';

function createScene() {
  const gc = testUtils.createGarbageCollector();
  onTestFinished(() => gc.releaseResources());
  const scene = createTrackedRenderView(gc);
  scene.renderer.setBackground(0, 0, 0);
  return { gc, ...scene };
}

function addSlice({ gc, renderer }, mapperValues = {}, slice = 8) {
  const image = gc.registerResource(vtkImageData.newInstance());
  image.setDimensions(SIZE, SIZE, SIZE);
  image
    .getPointData()
    .setScalars(
      vtkDataArray.newInstance({ values: new Uint8Array(SIZE ** 3).fill(50) })
    );
  const mapper = gc.registerResource(
    vtkImageResliceMapper.newInstance(mapperValues)
  );
  mapper.setInputData(image);
  mapper.setSlicePlane(
    gc.registerResource(
      vtkPlane.newInstance({ normal: [0, 0, 1], origin: [8, 8, slice] })
    )
  );
  const actor = gc.registerResource(vtkImageSlice.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setColorWindow(255);
  actor.getProperty().setColorLevel(127.5);
  renderer.addActor(actor);
  return { actor, mapper };
}

// Draws with a class of an application, made by addMethods(publicAPI, model)
function useOwnMapper(addMethods) {
  registerOverride(
    'vtkImageResliceMapper',
    macro.newInstance((publicAPI, model, initialValues) => {
      vtkOpenGLImageResliceMapper.extend(publicAPI, model, initialValues);
      addMethods(publicAPI, model);
    })
  );
  onTestFinished(() =>
    registerOverride(
      'vtkImageResliceMapper',
      vtkOpenGLImageResliceMapper.newInstance
    )
  );
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'a subclass can write the slab thickness into its shader',
  () => {
    useOwnMapper((publicAPI, model) => {
      const { replaceShaderValues } = publicAPI;
      publicAPI.replaceShaderValues = (shaders, ren, actor) => {
        replaceShaderValues(shaders, ren, actor);
        const level = (model.renderable.getSlabThickness() / 10).toFixed(3);
        shaders.Fragment = shaders.Fragment.replace(
          IMPLEMENTATION,
          `gl_FragData[0] = vec4(vec3(${level}), 1.0);`
        );
      };
    });
    const scene = createScene();
    const { mapper } = addSlice(scene, { slabThickness: 2 });
    scene.renderer.resetCamera();
    const levels = [2, 4, 10].map((thickness) => {
      mapper.setSlabThickness(thickness);
      scene.renderWindow.render();
      return readCenterPixel(scene.view)[0];
    });
    expect(levels).toEqual([51, 102, 255]);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'removed shader replacements are gone when the slab changes too',
  () => {
    const scene = createScene();
    const { mapper } = addSlice(scene, { slabThickness: 4 });
    scene.renderer.resetCamera();
    const draw = () => {
      scene.renderWindow.render();
      return readCenterPixel(scene.view)[0];
    };
    mapper.setViewSpecificProperties({
      OpenGL: {
        ShaderReplacements: [
          {
            shaderType: 'Fragment',
            originalValue: IMPLEMENTATION,
            replaceFirst: false,
            replacementValue: 'gl_FragData[0] = vec4(1.0);',
            replaceAll: false,
          },
        ],
      },
    });
    expect(draw()).toBe(255);
    mapper.setViewSpecificProperties({});
    mapper.setSlabThickness(6);
    expect(draw()).toBe(50);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'a render pass can write the slab type into the shader',
  () => {
    const scene = createScene();
    const { actor, mapper } = addSlice(scene, { slabThickness: 4 });
    actor.getProperty().setOpacity(0.5);
    scene.renderer.resetCamera();
    const replace = (shaders) => {
      shaders.Fragment = shaders.Fragment.replace(
        IMPLEMENTATION,
        `gl_FragData[0] = vec4(vec3(${mapper.getSlabType()}.0 / 5.0), 1.0);`
      );
    };
    const pass = macro.newInstance((publicAPI, model, initialValues) => {
      vtkRenderPass.extend(publicAPI, model, initialValues);
      publicAPI.getShaderReplacement = () => replace;
      publicAPI.incrementOpaqueActorCount = () => {};
      publicAPI.incrementTranslucentActorCount = () => {};
      publicAPI.traverse = (view) =>
        ['buildPass', 'cameraPass', 'translucentPass'].forEach((operation) => {
          publicAPI.setCurrentOperation(operation);
          view.traverse(publicAPI);
        });
    })();
    scene.view.setRenderPasses([scene.gc.registerResource(pass)]);
    const levels = [0, 1, 3].map((slabType) => {
      mapper.setSlabType(slabType);
      scene.renderWindow.render();
      return readCenterPixel(scene.view)[0];
    });
    expect(levels).toEqual([0, 51, 153]);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'a translucent pass of a subclass can write the slab thickness into the shader',
  () => {
    const scene = createScene();
    const { actor, mapper } = addSlice(scene, { slabThickness: 1 });
    actor.getProperty().setOpacity(0.5);
    scene.renderer.resetCamera();
    const replace = (shaders) => {
      shaders.Fragment = shaders.Fragment.replace(
        IMPLEMENTATION,
        `gl_FragData[0] = vec4(vec3(${mapper.getSlabThickness()}.0 / 5.0), 1.0);
         gl_FragData[1].r = 1.0;`
      );
    };
    const translucentPass = macro.newInstance(
      (publicAPI, model, initialValues) => {
        vtkOrderIndependentTranslucentPass.extend(
          publicAPI,
          model,
          initialValues
        );
        publicAPI.getShaderReplacement = () => replace;
      }
    )();
    scene.view.setRenderPasses([
      scene.gc.registerResource(
        vtkForwardPass.newInstance({ translucentPass })
      ),
    ]);
    const levels = [1, 2, 4].map((thickness) => {
      mapper.setSlabThickness(thickness);
      scene.renderWindow.render();
      return readCenterPixel(scene.view)[0];
    });
    expect(levels).toEqual([51, 102, 204]);
  }
);

it
  .skipIf(__VTK_TEST_NO_WEBGL__)
  .each(['applyShaderReplacements', 'replaceShaderCoincidentOffset'])(
  'a subclass can change the texture read in %s',
  (method) => {
    useOwnMapper((publicAPI) => {
      const superMethod = publicAPI[method];
      publicAPI[method] = (shaders, ...rest) => {
        superMethod(shaders, ...rest);
        shaders.Fragment = shaders.Fragment.replace(
          'return texture(volumeTexture[0], tc0);',
          'return 1.0 - texture(volumeTexture[0], tc0);'
        );
      };
    });
    const scene = createScene();
    addSlice(scene);
    scene.renderer.resetCamera();
    scene.renderWindow.render();
    expect(readCenterPixel(scene.view)[0]).toBe(205);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__).each([0, 1.5, 10])(
  'a replaced texture read applies to a slab with thickness %s',
  (slabThickness) => {
    const scene = createScene();
    const { mapper } = addSlice(scene, {
      slabThickness,
      slabType: SlabTypes.MEAN,
    });
    mapper.getViewSpecificProperties().OpenGL = {
      ShaderReplacements: [
        {
          shaderType: 'Fragment',
          originalValue: 'return texture(volumeTexture[0], tc0);',
          replaceFirst: false,
          replacementValue: 'return 1.0 - texture(volumeTexture[0], tc0);',
          replaceAll: false,
        },
      ],
    };
    scene.renderer.resetCamera();
    scene.renderWindow.render();
    expect(readCenterPixel(scene.view)[0]).toBe(205);
  }
);

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'mappers of a subclass that share a program can set uniforms after a rebuild only',
  () => {
    useOwnMapper((publicAPI, model) => {
      const { replaceShaderValues, setMapperShaderParameters } = publicAPI;
      publicAPI.replaceShaderValues = (shaders, ren, actor) => {
        replaceShaderValues(shaders, ren, actor);
        shaders.Fragment = shaders.Fragment.replace(
          'void main()',
          'uniform float tint;\nvoid main()'
        ).replace(IMPLEMENTATION, 'gl_FragData[0].rgb = vec3(tint);');
      };
      publicAPI.setMapperShaderParameters = (cellBO, ren, actor) => {
        const isRebuilt =
          cellBO.getShaderSourceTime().getMTime() >
          cellBO.getAttributeUpdateTime().getMTime();
        setMapperShaderParameters(cellBO, ren, actor);
        if (isRebuilt) {
          const { tint } = model.renderable.getViewSpecificProperties();
          cellBO.getProgram().setUniformf('tint', tint);
        }
      };
    });
    const scene = createScene();
    // Two slices in one place, of which one is drawn over the other
    const slices = [0.2, 0.8].map((tint, i) => {
      const slice = addSlice(scene, {}, 7 + i);
      slice.mapper.getViewSpecificProperties().tint = tint;
      return slice;
    });
    scene.renderer.resetCamera();
    const levels = [0, 1, 0, 1].map((shown) => {
      slices[1].actor.getProperty().setOpacity(shown);
      scene.renderWindow.render();
      return readCenterPixel(scene.view)[0];
    });
    expect(levels).toEqual([51, 204, 51, 204]);
  }
);
