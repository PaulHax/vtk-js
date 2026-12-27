import { expect, it } from 'vitest';

import 'vtk.js/Sources/Rendering/WebGPU/Profiles/Geometry';
import * as macro from 'vtk.js/Sources/macros';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkPlaneSource from 'vtk.js/Sources/Filters/Sources/PlaneSource';
import vtkActor from 'vtk.js/Sources/Rendering/Core/Actor';
import vtkMapper from 'vtk.js/Sources/Rendering/Core/Mapper';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import vtkViewNode from 'vtk.js/Sources/Rendering/SceneGraph/ViewNode';
import vtkWebGPUBufferManager from 'vtk.js/Sources/Rendering/WebGPU/BufferManager';
import vtkWebGPUCellArrayMapper from 'vtk.js/Sources/Rendering/WebGPU/CellArrayMapper';
import vtkWebGPUPolyDataMapper from 'vtk.js/Sources/Rendering/WebGPU/PolyDataMapper';
import { registerOverride } from 'vtk.js/Sources/Rendering/WebGPU/ViewNodeFactory';
import testUtils, { pixelAt } from 'vtk.js/Sources/Testing/testUtils';

const { BufferUsage, PrimitiveTypes } = vtkWebGPUBufferManager;

const SIZE = 64;
const RED = [255, 0, 0, 255];

// A view of a red actor whose mapper has a node of the given class. draw(x)
// shows two units around (x, 0, 0).
function createScene(gc, extendNode) {
  registerOverride(
    'vtkApplicationMapper',
    macro.newInstance(extendNode, 'vtkWebGPUApplicationMapper')
  );
  const newMapper = macro.newInstance((publicAPI, model, initialValues) => {
    vtkMapper.extend(publicAPI, model, initialValues);
    model.classHierarchy.push('vtkApplicationMapper');
  }, 'vtkApplicationMapper');
  const mapper = gc.registerResource(newMapper());
  const actor = gc.registerResource(vtkActor.newInstance());
  actor.setMapper(mapper);
  actor.getProperty().setLighting(false);
  actor.getProperty().setColor(1, 0, 0);

  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(
    vtkRenderer.newInstance({ background: [0, 0, 0] })
  );
  renderWindow.addRenderer(renderer);
  renderer.addActor(actor);
  const view = gc.registerResource(renderWindow.newAPISpecificView('WebGPU'));
  view.setContainer(testUtils.createRenderContainer(gc, SIZE));
  renderWindow.addView(view);
  view.setSize(SIZE, SIZE);

  const camera = renderer.getActiveCamera();
  camera.setParallelProjection(true);
  camera.setParallelScale(1);
  camera.setClippingRange(1, 8);

  const draw = async (x) => {
    camera.setFocalPoint(x, 0, 0);
    camera.setPosition(x, 0, 4);
    const capture = view.captureNextImage();
    renderWindow.render();
    return testUtils.getImageDataFromURI(await capture);
  };
  return { mapper, draw };
}

// A square of half a unit around (x, 0, 0)
function getCorners(x) {
  return [
    [x - 0.25, -0.25, 0],
    [x + 0.25, -0.25, 0],
    [x + 0.25, 0.25, 0],
    [x - 0.25, 0.25, 0],
  ];
}

function createSquare(x) {
  const polyData = vtkPolyData.newInstance();
  polyData.getPoints().setData(Float64Array.from(getCorners(x).flat()), 3);
  polyData.getPolys().setData(Uint32Array.from([4, 0, 1, 2, 3]));
  return polyData;
}

const expectSquareInTheMiddle = (image) =>
  expect(
    [15, 25, 32, 39, 48].map(
      (x) => pixelAt(image, x, SIZE / 2).join() === RED.join()
    )
  ).toEqual([false, true, true, true, false]);

const NO_SHIFT = () => [0, 0, 0];
const ACTOR_SHIFT = ({ WebGPUActor, WebGPURenderer }) =>
  WebGPUActor.getBufferShift(WebGPURenderer);
const RENDERER_SHIFT = ({ WebGPURenderer }) =>
  WebGPURenderer.getStabilizedCenterByReference().map((value) => -value);

// A node that packs the vertices of the square in its build pass, moved by the
// given shift
const createPackingNode = (x, getShift) => (publicAPI, model, values) => {
  vtkWebGPUCellArrayMapper.extend(publicAPI, model, values);

  let vertices;
  const superBuildPass = publicAPI.buildPass;
  publicAPI.buildPass = (prepass) => {
    superBuildPass(prepass);
    if (prepass) {
      publicAPI.setCurrentInput(model.renderable.getInputData());
      const shift = getShift(model);
      const [a, b, c, d] = getCorners(x);
      vertices = [a, b, c, a, c, d].flatMap((corner) => [
        ...corner.map((value, axis) => value + shift[axis]),
        1,
      ]);
    }
  };

  publicAPI.updateBuffers = () => {
    model.vertexInput.addBuffer(
      model.device.getBufferManager().getBuffer({
        hash: `application${vertices}`,
        usage: BufferUsage.RawVertex,
        format: 'float32x4',
        nativeArray: Float32Array.from(vertices),
      }),
      ['vertexBC']
    );
    publicAPI.setNumberOfInstances(1);
    publicAPI.setNumberOfVertices(vertices.length / 4);
    publicAPI.setTopology('triangle-list');
    publicAPI.updateUBO();
  };
};

it.skipIf(!__VTK_TEST_WEBGPU__).each([
  ['the points of a mesh', 5, NO_SHIFT, createSquare],
  ['points for an image', 5, NO_SHIFT, () => vtkImageData.newInstance()],
  ['points with the shift of the actor', 5, ACTOR_SHIFT, createSquare],
  ['far points with the shift of the actor', 1e7, ACTOR_SHIFT, createSquare],
  [
    'far points of its own with a shift of its own',
    1e7,
    RENDERER_SHIFT,
    (x) => createSquare(x + 1),
  ],
])(
  'WebGPU mapper nodes of an application can pack %s in the build pass',
  async (_, x, getShift, createInput) => {
    const gc = testUtils.createGarbageCollector();
    const { mapper, draw } = createScene(gc, createPackingNode(x, getShift));
    mapper.setInputData(gc.registerResource(createInput(x)));
    expectSquareInTheMiddle(await draw(x));
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU mapper nodes that extend one of the toolkit can take the shift of a frame before the mapper gets new points',
  async () => {
    const gc = testUtils.createGarbageCollector();
    let shift;
    let bcwc;
    const { mapper, draw } = createScene(gc, (publicAPI, model, values) => {
      vtkWebGPUPolyDataMapper.extend(publicAPI, model, values);
      const actorNode = () =>
        publicAPI.getFirstAncestorOfType('vtkWebGPUActor');
      const rendererNode = () =>
        publicAPI.getFirstAncestorOfType('vtkWebGPURenderer');
      const superBuildPass = publicAPI.buildPass;
      publicAPI.buildPass = (prepass) => {
        if (prepass) {
          shift = [...actorNode().getBufferShift(rendererNode())];
        }
        superBuildPass(prepass);
      };
      publicAPI.opaquePass = (prepass) => {
        if (prepass) {
          bcwc = actorNode().getKeyMatrices(rendererNode()).bcwc;
        }
      };
    });
    const source = gc.registerResource(vtkPlaneSource.newInstance());
    mapper.setInputConnection(source.getOutputPort());

    for (const x of [1e7, 3e7]) {
      source.setOrigin(x - 0.25, -0.25, 0);
      source.setPoint1(x + 0.25, -0.25, 0);
      source.setPoint2(x - 0.25, 0.25, 0);
      // eslint-disable-next-line no-await-in-loop
      expectSquareInTheMiddle(await draw(x));
      // The matrix takes a point that the node packs back to its place.
      expect(x + shift[0] + bcwc[12]).toBe(x);
    }
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'WebGPU mapper nodes of an application without a current input draw exact far points',
  async () => {
    const gc = testUtils.createGarbageCollector();
    const x = 1e7;
    const { mapper, draw } = createScene(gc, (publicAPI, model, values) => {
      vtkViewNode.extend(publicAPI, model, values);
      const cellMapper = vtkWebGPUCellArrayMapper.newInstance();
      publicAPI.buildPass = (prepass) => {
        if (prepass) {
          const polyData = model.renderable.getInputData();
          cellMapper.setCellArray(polyData.getPolys());
          cellMapper.setCurrentInput(polyData);
          cellMapper.setPrimitiveType(PrimitiveTypes.Triangles);
          cellMapper.setRenderable(model.renderable);
          publicAPI.prepareNodes();
          publicAPI.addMissingChildren([cellMapper]);
          publicAPI.removeUnusedNodes();
        }
      };
    });
    mapper.setInputData(gc.registerResource(createSquare(x)));
    expectSquareInTheMiddle(await draw(x));
  }
);
