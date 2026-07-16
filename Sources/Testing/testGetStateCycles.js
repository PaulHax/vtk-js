import { it, expect } from 'vitest';
import macro from 'vtk.js/Sources/macros';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkRenderer from 'vtk.js/Sources/Rendering/Core/Renderer';
import vtkRenderWindow from 'vtk.js/Sources/Rendering/Core/RenderWindow';
import { createConeActor } from 'vtk.js/Sources/Testing/renderTestUtils';

// ----------------------------------------------------------------------------
// vtkCycleNode: minimal vtkObject that references other vtkObjects
// ----------------------------------------------------------------------------

function extend(publicAPI, model, initialValues = {}) {
  Object.assign(model, { other: null, list: [] }, initialValues);
  macro.obj(publicAPI, model);
  model.classHierarchy.push('vtkCycleNode');
  macro.setGet(publicAPI, model, ['other', 'list']);
}

const newInstance = macro.newInstance(extend, 'vtkCycleNode');

it('Test getState breaks direct reference cycles', () => {
  const a = newInstance();
  const b = newInstance();
  a.setOther(b);
  b.setOther(a);

  const state = a.getState();
  expect(state.vtkClass).toBe('vtkCycleNode');
  expect(state.other.vtkClass, 'the referenced object serializes').toBe(
    'vtkCycleNode'
  );
  expect(state.other.other, 'the back reference serializes as null').toBeNull();

  // JSON.stringify routes through toJSON()/getState() and must not throw.
  expect(() => JSON.stringify(a)).not.toThrow();
});

it('Test getState breaks self references', () => {
  const a = newInstance();
  a.setOther(a);

  expect(a.getState().other, 'a self reference serializes as null').toBeNull();
});

it('Test getState breaks reference cycles through arrays', () => {
  const a = newInstance();
  const b = newInstance();
  a.setList([b]);
  b.setList([a]);

  const state = a.getState();
  expect(state.list[0].vtkClass, 'the referenced object serializes').toBe(
    'vtkCycleNode'
  );
  expect(
    state.list[0].list[0],
    'the back reference serializes as null'
  ).toBeNull();
});

it('Test getState serializes shared references that are not cycles', () => {
  const shared = newInstance();
  const root = newInstance();
  root.setList([shared, shared]);

  const state = root.getState();
  expect(state.list[0].vtkClass, 'the first occurrence serializes').toBe(
    'vtkCycleNode'
  );
  expect(state.list[1].vtkClass, 'the second occurrence serializes too').toBe(
    'vtkCycleNode'
  );
});

it('Test getState breaks reference cycles through a getState override', () => {
  // Point data wraps getState() and passes on only the documented argument.
  const polyData = vtkPolyData.newInstance();
  polyData.getPointData().set({ dataset: polyData }, true);

  const { pointData } = polyData.getState();
  expect(pointData.vtkClass).toBe('vtkDataSetAttributes');
  expect(pointData.dataset, 'the back reference serializes as null').toBeNull();
});

it('Test getState works again after an exception', () => {
  const a = newInstance();
  const b = newInstance();
  a.setOther(b);
  b.setOther({
    isA: () => true,
    getState: () => {
      throw new Error('cannot serialize');
    },
  });
  expect(() => a.getState()).toThrow('cannot serialize');

  b.setOther(null);
  expect(a.getState()?.other?.vtkClass).toBe('vtkCycleNode');
});

// Rendering creates the view nodes, passes and GPU objects, which refer back to
// one another.
async function stringifyRenderedView(viewAPI) {
  const gc = testUtils.createGarbageCollector();
  const renderWindow = gc.registerResource(vtkRenderWindow.newInstance());
  const renderer = gc.registerResource(vtkRenderer.newInstance());
  renderWindow.addRenderer(renderer);
  renderer.addActor(createConeActor(gc));
  renderer.resetCamera();

  const view = gc.registerResource(renderWindow.newAPISpecificView(viewAPI));
  view.setContainer(testUtils.createRenderContainer(gc));
  renderWindow.addView(view);
  view.setSize(64, 64);

  const image = view.captureNextImage();
  renderWindow.render();
  await image;
  return JSON.stringify(view);
}

it.skipIf(__VTK_TEST_NO_WEBGL__)(
  'Test JSON.stringify of a rendered WebGL view',
  async () => {
    const state = JSON.parse(await stringifyRenderedView('WebGL'));
    expect(state.vtkClass).toBe('vtkOpenGLRenderWindow');
  }
);

it.skipIf(!__VTK_TEST_WEBGPU__)(
  'Test JSON.stringify of a rendered WebGPU view',
  async () => {
    const state = JSON.parse(await stringifyRenderedView('WebGPU'));
    expect(state.vtkClass).toBe('vtkWebGPURenderWindow');
  }
);
