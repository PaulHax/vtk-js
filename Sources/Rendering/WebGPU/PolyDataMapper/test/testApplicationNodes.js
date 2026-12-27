import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import * as macro from 'vtk.js/Sources/macros';
import vtkCellArray from 'vtk.js/Sources/Common/Core/CellArray';
import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkTexture from 'vtk.js/Sources/Rendering/Core/Texture';
import vtkRenderPass from 'vtk.js/Sources/Rendering/SceneGraph/RenderPass';
import vtkViewNode from 'vtk.js/Sources/Rendering/SceneGraph/ViewNode';
import vtkWebGPUActor from 'vtk.js/Sources/Rendering/WebGPU/Actor';
import vtkWebGPUBufferManager from 'vtk.js/Sources/Rendering/WebGPU/BufferManager';
import vtkWebGPUCellArrayMapper from 'vtk.js/Sources/Rendering/WebGPU/CellArrayMapper';
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import vtkWebGPUPolyDataMapper from 'vtk.js/Sources/Rendering/WebGPU/PolyDataMapper';
import { registerOverride } from 'vtk.js/Sources/Rendering/WebGPU/ViewNodeFactory';
import testUtils, { pixelAt } from 'vtk.js/Sources/Testing/testUtils';

const { BufferUsage } = vtkWebGPUBufferManager;

const SIZE = 64;
const RED = [255, 0, 0, 255];
const GREEN = [0, 255, 0, 255];
const BLUE = [0, 0, 255, 255];

const webgpuIt = it.skipIf(!__VTK_TEST_WEBGPU__);

// A class of an application: one of the toolkit with some of its methods
// replaced. It has no class name of its own.
const extendClass = (toolkitClass, replaceMethods) =>
  macro.newInstance((publicAPI, model, initialValues) => {
    toolkitClass.extend(publicAPI, model, initialValues);
    replaceMethods?.(publicAPI, model);
  });

// An object of the scene that is drawn by a view node of an application
function createDrawnBy(gc, name, coreClass, newNode) {
  registerOverride(name, newNode);
  const newProp = macro.newInstance((publicAPI, model, initialValues) => {
    coreClass.extend(publicAPI, model, initialValues);
    model.classHierarchy.push(name);
  }, name);
  return gc.registerResource(newProp());
}

// Red point colors on two units around (x, 0, 0)
function createSquare(gc, x = 0) {
  const polyData = gc.registerResource(vtkPolyData.newInstance());
  const points = [x - 1, -1, 0, x + 1, -1, 0, x + 1, 1, 0, x - 1, 1, 0];
  polyData.getPoints().setData(Float32Array.from(points), 3);
  polyData.getPolys().setData(Uint32Array.from([4, 0, 1, 2, 3]));
  polyData.getPointData().setScalars(
    vtkDataArray.newInstance({
      name: 'colors',
      numberOfComponents: 4,
      values: Uint8Array.from([...RED, ...RED, ...RED, ...RED]),
    })
  );
  return polyData;
}

// A green square with red point colors that fills the view, on a blue
// background. The replacements are for the nodes of the cell array mapper, the
// mapper and the actor.
function createScene(gc, { cells, mapperNode, actorNode }) {
  const mapper = createDrawnBy(
    gc,
    'vtkApplicationMapper',
    vtkMapper,
    extendClass(vtkWebGPUPolyDataMapper, (publicAPI, model) => {
      publicAPI.createCellArrayMapper = extendClass(
        vtkWebGPUCellArrayMapper,
        cells
      );
      mapperNode?.(publicAPI, model);
    })
  );
  const square = createSquare(gc);
  mapper.setInputData(square);
  const actor = createDrawnBy(
    gc,
    'vtkApplicationActor',
    vtkActor,
    extendClass(vtkWebGPUActor, actorNode)
  );
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  actor.getProperty().setColor(0, 1, 0);

  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(
    vtkRenderer.newInstance({ background: [0, 0, 1] })
  );
  renderWindow.addRenderer(renderer);
  renderer.addActor(actor);
  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(1);
  camera.setPosition(0, 0, 4);
  camera.setFocalPoint(0, 0, 0);
  camera.setClippingRange(1, 8);
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);

  return {
    actor,
    camera,
    mapper,
    square,
    view,
    async drawAt(x = SIZE / 2) {
      const capture = view.captureNextImage();
      renderWindow.render();
      const image = await testUtils.getImageDataFromURI(await capture);
      return pixelAt(image, x, SIZE / 2);
    },
  };
}

// Draws the cells in the color that the WGSL expression gives.
function setColor(shaderReplacements, getExpression) {
  shaderReplacements.set('replaceShaderColor', (hash, pipeline) => {
    const fDesc = pipeline.getShaderDescription('fragment');
    const code = `diffuseColor = ${getExpression(pipeline)};`;
    fDesc.setCode(fDesc.getCode().replace('//VTK::Color::Impl', code));
  });
}

function createTexture(gc, rgba) {
  const texture = gc.registerResource(vtkTexture.newInstance());
  texture.setJsImageData(new ImageData(Uint8ClampedArray.from(rgba), 1, 1));
  return texture;
}

// Each one draws in red and, after a change by the application, in green. What
// changes is no input of the methods that it replaces.
const CELL_METHODS = {
  updateUBO: (gc) => {
    let color = [1, 0, 0, 1];
    return {
      cells: (publicAPI, model) => {
        model.UBO.addEntry('AppColor', 'vec4<f32>');
        setColor(model.shaderReplacements, () => 'mapperUBO.AppColor');
        const superUpdateUBO = publicAPI.updateUBO;
        publicAPI.updateUBO = () => {
          superUpdateUBO();
          model.UBO.setArray('AppColor', color);
          model.UBO.sendIfNeeded(model.WebGPURenderWindow.getDevice());
        };
      },
      change: () => {
        color = [0, 1, 0, 1];
      },
    };
  },
  computePipelineHash: (gc) => {
    let color = 'vec4<f32>(1.0, 0.0, 0.0, 1.0)';
    return {
      cells: (publicAPI, model) => {
        setColor(model.shaderReplacements, () => color);
        const superComputePipelineHash = publicAPI.computePipelineHash;
        publicAPI.computePipelineHash = () => {
          superComputePipelineHash();
          model.pipelineHash += color;
        };
      },
      change: () => {
        color = 'vec4<f32>(0.0, 1.0, 0.0, 1.0)';
      },
    };
  },
  updateTextures: (gc) => {
    let source = createTexture(gc, RED);
    return {
      cells: (publicAPI, model) => {
        setColor(
          model.shaderReplacements,
          () => 'textureLoad(AppTexture, vec2<i32>(0, 0), 0)'
        );
        const superUpdateTextures = publicAPI.updateTextures;
        publicAPI.updateTextures = () => {
          // This one drops the textures that it does not know.
          superUpdateTextures();
          const texture = model.device
            .getTextureManager()
            .getTextureForVTKTexture(source, 'AppTexture');
          model.textures.push(texture);
          model.textureViews.push(texture.createView('AppTexture'));
        };
      },
      change: () => {
        source = createTexture(gc, GREEN);
      },
    };
  },
  buildVertexInput: (gc) => {
    const colors = vtkDataArray.newInstance({
      numberOfComponents: 4,
      values: Float32Array.from([1, 2, 3, 4].flatMap(() => [1, 0, 0, 1])),
    });
    return {
      cells: (publicAPI, model) => {
        setColor(model.shaderReplacements, (pipeline) => {
          const vDesc = pipeline.getShaderDescription('vertex');
          vDesc.addOutput('vec4<f32>', 'appColorVS');
          const code = 'output.appColorVS = appColor;';
          vDesc.setCode(vDesc.getCode().replace('//VTK::Color::Impl', code));
          return 'input.appColorVS';
        });
        const superBuildVertexInput = publicAPI.buildVertexInput;
        publicAPI.buildVertexInput = () => {
          superBuildVertexInput();
          const indexBuffer = model.vertexInput.getIndexBuffer();
          const buffer = model.device.getBufferManager().getBuffer({
            hash: `app${colors.getMTime()}I${indexBuffer.getMTime()}`,
            usage: BufferUsage.PointArray,
            format: 'float32x4',
            dataArray: colors,
            indexBuffer,
          });
          model.vertexInput.addBuffer(buffer, ['appColor']);
        };
      },
      change: () => {
        colors.setData(colors.getData().map((_, i) => (i % 4) % 2));
        colors.modified();
      },
    };
  },
  updateBuffers: (gc) => ({
    cells: (publicAPI, model) => {
      publicAPI.updateBuffers = () => {
        publicAPI.updateTextures();
        const actor = model.WebGPUActor.getRenderable();
        const representation = actor.getProperty().getRepresentation();
        model.usage = publicAPI.getUsage(representation, model.primitiveType);
        publicAPI.buildVertexInput();
        publicAPI.updateCellScalarSSBO();
        const points = model.vertexInput.getBuffer('vertexBC');
        publicAPI.setNumberOfVertices(
          points.getSizeInBytes() / points.getStrideInBytes()
        );
        publicAPI.setTopology(publicAPI.getTopologyFromUsage(model.usage));
        publicAPI.updateUBO();
        publicAPI.setNumberOfInstances(1);
      };
    },
    change: ({ mapper }) => mapper.setScalarVisibility(false),
  }),
  prepareToDraw: (gc) => ({
    cells: (publicAPI, model) => {
      publicAPI.prepareToDraw = (renderEncoder) => {
        model.renderEncoder = renderEncoder;
        publicAPI.updateInput();
        publicAPI.updateBuffers();
        publicAPI.updateBindings();
        publicAPI.updatePipeline();
      };
    },
    change: ({ square }) => {
      const scalars = square.getPointData().getScalars();
      scalars.getData().set([...GREEN, ...GREEN, ...GREEN, ...GREEN]);
      scalars.modified();
    },
  }),
};

webgpuIt.each(Object.entries(CELL_METHODS))(
  'WebGPU cell array mappers of an application have their own %s() called in every frame',
  async (_, createMethods) => {
    const gc = testUtils.createGarbageCollector();
    const { cells, change } = createMethods(gc);
    const scene = createScene(gc, { cells });
    expect(await scene.drawAt()).toEqual(RED);
    expect(await scene.drawAt()).toEqual(RED);
    change(scene);
    expect(await scene.drawAt()).toEqual(GREEN);
    expect(await scene.drawAt()).toEqual(GREEN);
  }
);

webgpuIt.each(['traverse', 'apply'])(
  'WebGPU cell array mappers of an application can stay out of a pass in their own %s()',
  async (name) => {
    const gc = testUtils.createGarbageCollector();
    let isShown = true;
    const { drawAt } = createScene(gc, {
      cells: (publicAPI) => {
        const superMethod = publicAPI[name];
        publicAPI[name] = (renderPass, ...rest) => {
          if (isShown || renderPass.getOperation() !== 'opaquePass') {
            superMethod(renderPass, ...rest);
          }
        };
      },
    });
    expect(await drawAt()).toEqual(RED);
    isShown = false;
    expect(await drawAt()).toEqual(BLUE);
    isShown = true;
    expect(await drawAt()).toEqual(RED);
  }
);

webgpuIt(
  'WebGPU nodes that an application adds below a cell array mapper take part in the passes',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const passes = new Set();
    const newChild = extendClass(vtkViewNode, (publicAPI) => {
      publicAPI.buildPass = () => passes.add('build');
      publicAPI.opaquePass = () => passes.add('opaque');
    });
    const { drawAt } = createScene(gc, {
      cells: (publicAPI) => {
        const superBuildPass = publicAPI.buildPass;
        publicAPI.buildPass = (prepass) => {
          superBuildPass(prepass);
          if (prepass && !publicAPI.getChildren().length) {
            publicAPI.addMissingChildren([newChild()]);
          }
        };
      },
    });
    await drawAt();
    expect([...passes]).toEqual(['build', 'opaque']);
  }
);

webgpuIt(
  'WebGPU mapper nodes of an application can start again with new cell array mappers',
  async () => {
    const gc = testUtils.createGarbageCollector();
    let color = 'vec4<f32>(1.0, 0.0, 0.0, 1.0)';
    let isNew = false;
    const { drawAt } = createScene(gc, {
      cells: (publicAPI, model) => {
        const ownColor = color;
        setColor(model.shaderReplacements, () => ownColor);
        const superComputePipelineHash = publicAPI.computePipelineHash;
        publicAPI.computePipelineHash = () => {
          superComputePipelineHash();
          model.pipelineHash += ownColor;
        };
      },
      mapperNode: (publicAPI, model) => {
        const superUpdate = publicAPI.updateCellArrayMappers;
        publicAPI.updateCellArrayMappers = (poly) => {
          if (isNew) {
            isNew = false;
            model.primitives.fill(null);
          }
          superUpdate(poly);
        };
      },
    });
    expect(await drawAt()).toEqual(RED);
    color = 'vec4<f32>(0.0, 1.0, 0.0, 1.0)';
    isNew = true;
    expect(await drawAt()).toEqual(GREEN);
    expect(await drawAt()).toEqual(GREEN);
  }
);

webgpuIt(
  'WebGPU mapper nodes of an application can give a cell array mapper other cells for a while',
  async () => {
    const gc = testUtils.createGarbageCollector();
    // It covers the right half of the row that drawAt() reads.
    const triangle = vtkCellArray.newInstance({
      values: Uint32Array.from([3, 0, 1, 2]),
    });
    let drawsTriangle = false;
    const { drawAt } = createScene(gc, {
      mapperNode: (publicAPI, model) => {
        const superUpdate = publicAPI.updateCellArrayMappers;
        publicAPI.updateCellArrayMappers = (poly) => {
          superUpdate(poly);
          if (drawsTriangle) {
            model.children[0].setCellArray(triangle);
          }
        };
      },
    });
    expect(await drawAt(SIZE / 4)).toEqual(RED);
    drawsTriangle = true;
    expect(await drawAt(SIZE / 4)).toEqual(BLUE);
    expect(await drawAt((3 * SIZE) / 4)).toEqual(RED);
    drawsTriangle = false;
    expect(await drawAt(SIZE / 4)).toEqual(RED);
  }
);

webgpuIt(
  'WebGPU actor nodes of an application can draw a second mapper',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const second = gc.registerResource(vtkMapper.newInstance());
    second.setInputData(createSquare(gc, 2));
    const { camera, drawAt } = createScene(gc, {
      actorNode: (publicAPI, model) => {
        const superBuildPass = publicAPI.buildPass;
        publicAPI.buildPass = (prepass) => {
          superBuildPass(prepass);
          if (prepass) {
            publicAPI.addMissingNode(second);
          }
        };
        publicAPI.traverseOpaquePass = (renderPass) => {
          publicAPI.apply(renderPass, true);
          model.children.forEach((child) => child.traverse(renderPass));
          publicAPI.apply(renderPass, false);
        };
      },
    });
    camera.setFocalPoint(1, 0, 0);
    camera.setPosition(1, 0, 4);
    for (let frame = 0; frame < 2; frame++) {
      // eslint-disable-next-line no-await-in-loop
      expect(await drawAt(SIZE / 4)).toEqual(RED);
      // eslint-disable-next-line no-await-in-loop
      expect(await drawAt((3 * SIZE) / 4)).toEqual(RED);
    }
  }
);

webgpuIt(
  'WebGPU mapper nodes of an application take part in the query pass',
  async () => {
    const gc = testUtils.createGarbageCollector();
    let isAsked = false;
    const { drawAt } = createScene(gc, {
      mapperNode: (publicAPI) => {
        publicAPI.queryPass = () => {
          isAsked = true;
        };
      },
    });
    await drawAt();
    expect(isAsked).toBe(true);
  }
);

webgpuIt(
  'WebGPU cell array mappers of a hidden actor are there for the shaders of an application',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { actor, mapper, view, drawAt } = createScene(gc, {});
    actor.setVisibility(false);
    expect(await drawAt()).toEqual(BLUE);
    view
      .getViewNodeFor(mapper)
      .getChildren()
      .forEach((cellMapper) =>
        setColor(
          cellMapper.getShaderReplacements(),
          () => 'vec4<f32>(0.0, 1.0, 0.0, 1.0)'
        )
      );
    actor.setVisibility(true);
    expect(await drawAt()).toEqual(GREEN);
  }
);

webgpuIt(
  'WebGPU passes of an application see an actor that became opaque in the same frame',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const { actor, view, drawAt } = createScene(gc, {});
    actor.getProperty().setOpacity(0.5);
    const counts = { opaque: 0, translucent: 0 };
    const newCountPass = extendClass(vtkRenderPass, (publicAPI) => {
      publicAPI.incrementOpaqueActorCount = () => {
        counts.opaque++;
      };
      publicAPI.incrementTranslucentActorCount = () => {
        counts.translucent++;
      };
    });
    const countPass = gc.registerResource(newCountPass());
    countPass.setCurrentOperation('queryPass');
    const newPass = extendClass(vtkWebGPUForwardPass, (publicAPI) => {
      const superTraverse = publicAPI.traverse;
      publicAPI.traverse = (viewNode, parent) => {
        superTraverse(viewNode, parent);
        viewNode.traverse(countPass);
        actor.getProperty().setOpacity(1);
        viewNode.traverse(countPass);
        actor.getProperty().setOpacity(0.5);
      };
    });
    view.setRenderPasses([newPass()]);
    await drawAt();
    expect(counts).toEqual({ opaque: 1, translucent: 1 });
  }
);
