import { it, expect } from 'vitest';
import macro from 'vtk.js/Sources/macros';
import vtkAppendPolyData from 'vtk.js/Sources/Filters/General/AppendPolyData';
import vtkConeSource from 'vtk.js/Sources/Filters/Sources/ConeSource';

const model = {};
const publicAPI = {};
const numInputs = 2;
const numOutputs = 4;

const inLeft = new Float32Array(3);
const inRight = new Float32Array(3);
for (let i = 0; i < inLeft.length; i++) {
  inLeft[i] = i;
  inRight[i] = i + 3;
}

// const daLeft = vtkDataArray.newInstance({ name: 'left', values: inLeft });
// const daRight = vtkDataArray.newInstance({ name: 'left', values: inLeft });

publicAPI.requestData = (inData, outData) => {
  // implement requestData
  outData[0] = inData.reduce((inArray1, inArray2) =>
    inArray2.map((d, i) => d + inArray1[i])
  );
  outData[1] = inData.reduce((inArray1, inArray2) =>
    inArray2.map((d, i) => d - inArray1[i])
  );
  outData[2] = inData.reduce((inArray1, inArray2) =>
    inArray2.map((d, i) => d * inArray1[i])
  );
  outData[3] = inData.reduce((inArray1, inArray2) =>
    inArray2.map((d, i) => d / inArray1[i])
  );
};

it('Macro methods algo tests', () => {
  macro.obj(publicAPI, model);
  macro.algo(publicAPI, model, numInputs, numOutputs);

  // Override shouldUpdate to prevent the need of getMTime()
  publicAPI.shouldUpdate = () => true;

  expect(publicAPI.setInputData, 'populate publicAPI').toBeTruthy();

  publicAPI.setInputData(inLeft, 0);
  publicAPI.setInputData(inRight, 1);
  expect(publicAPI.getInputData(0), 'return input data').toBe(inLeft);

  publicAPI.update();
  let output = publicAPI.getOutputData(0);
  expect(output, 'Add two input arrays').toEqual(new Float32Array([3, 5, 7]));

  output = publicAPI.getOutputData(1);
  expect(output, 'Subtract two input arrays').toEqual(
    new Float32Array([3, 3, 3])
  );

  output = publicAPI.getOutputData(2);
  expect(output, 'Multiply two input arrays').toEqual(
    new Float32Array([0, 4, 10])
  );

  const outputPort = publicAPI.getOutputPort(3);
  expect(outputPort(), 'Divide two input arrays, using outputPort').toEqual(
    new Float32Array([Infinity, 4, 2.5])
  );
});

it('Macro shouldUpdate returns true if output is deleted', () => {
  const algo = {
    publicAPI: {},
    model: {},
  };
  const input1 = {
    publicAPI: {},
    model: {},
  };

  const input2 = {
    publicAPI: {},
    model: {},
  };

  macro.obj(algo.publicAPI, algo.model);
  macro.algo(algo.publicAPI, algo.model, 1, 1);

  macro.obj(input1.publicAPI, input1.model);
  macro.obj(input2.publicAPI, input2.model);

  // trivial producer
  algo.publicAPI.requestData = (inData, outData) => {
    outData[0] = inData[0];
  };

  algo.publicAPI.setInputData(input1.publicAPI, 0);
  expect(input1.publicAPI, 'Trivial producer outputs first input data').toBe(
    algo.publicAPI.getOutputData()
  );

  // delete output data
  algo.publicAPI.getOutputData().delete();

  // set new data
  algo.publicAPI.setInputData(input2.publicAPI, 0);
  expect(input2.publicAPI, 'Trivial producer outputs second input data').toBe(
    algo.publicAPI.getOutputData()
  );
});

it('Macro shouldUpdate handles an output that is not a vtk object', () => {
  const algo = { publicAPI: {}, model: {} };
  const input = { publicAPI: {}, model: {} };
  macro.obj(algo.publicAPI, algo.model);
  macro.algo(algo.publicAPI, algo.model, 1, 1);
  macro.obj(input.publicAPI, input.model);

  // Like a writer, the output is the file content.
  let writes = 0;
  algo.publicAPI.requestData = (inData, outData) => {
    writes++;
    outData[0] = `file ${writes}`;
  };
  algo.publicAPI.setInputData(input.publicAPI);

  expect(algo.publicAPI.getOutputData()).toBe('file 1');
  expect(algo.publicAPI.getOutputData()).toBe('file 1');

  algo.publicAPI.modified();
  expect(algo.publicAPI.getOutputData()).toBe('file 2');

  input.publicAPI.modified();
  expect(algo.publicAPI.getOutputData()).toBe('file 3');
  expect(writes).toBe(3);
});

function newFilter() {
  const filter = {};
  const state = {};
  macro.obj(filter, state);
  macro.algo(filter, state, 1, 1);
  filter.requestData = ([input], output) => {
    const data = { input };
    macro.obj(data, {});
    output[0] = data;
  };
  return filter;
}

it('checks each filter once when reading a clean chain', () => {
  const filters = Array.from({ length: 15 }, newFilter);
  let checks = 0;
  filters.forEach((filter, index) => {
    if (index) {
      filter.setInputConnection(filters[index - 1].getOutputPort());
    }
    const shouldUpdate = filter.shouldUpdate;
    filter.shouldUpdate = () => {
      checks++;
      return shouldUpdate();
    };
  });

  const last = filters.at(-1);
  const output = last.getOutputData();
  checks = 0;
  expect(last.getOutputData()).toBe(output);
  expect(checks).toBe(filters.length);

  filters[0].modified();
  expect(last.shouldUpdate()).toBe(true);
  expect(filters[0].shouldUpdate()).toBe(true);
  expect(last.getOutputData()).not.toBe(output);
});

it('sees replacement and modification of a shared producer output', () => {
  const source = newFilter();
  const consumer = newFilter();
  consumer.setInputConnection(source.getOutputPort());
  const sibling = newFilter();
  sibling.setInputConnection(source.getOutputPort());
  const first = consumer.getOutputData();
  expect(sibling.getOutputData().input).toBe(first.input);

  source.modified();
  const replacement = sibling.getOutputData().input;
  expect(replacement).not.toBe(first.input);
  const second = consumer.getOutputData();
  expect(second.input).toBe(replacement);

  replacement.modified();
  expect(consumer.getOutputData()).not.toBe(second);
});

it('invalidates a filter when switching between already computed inputs', () => {
  const first = newFilter();
  const second = newFilter();
  const firstOutput = first.getOutputData();
  const secondOutput = second.getOutputData();
  const consumer = newFilter();
  consumer.setInputConnection(first.getOutputPort());
  expect(consumer.getOutputData().input).toBe(firstOutput);

  consumer.setInputConnection(second.getOutputPort());
  const output = consumer.getOutputData();
  expect(output.input).toBe(secondOutput);
  consumer.setInputConnection(second.getOutputPort());
  expect(consumer.getOutputData()).toBe(output);

  consumer.setInputConnection(null);
  expect(consumer.getOutputData().input).toBeNull();
});

it('accepts a custom input connection without a filter', () => {
  const source = newFilter();
  const consumer = newFilter();
  consumer.setInputConnection(() => source.getOutputData());
  const output = consumer.getOutputData();
  expect(consumer.getOutputData()).toBe(output);
  source.modified();
  expect(consumer.getOutputData().input).not.toBe(output.input);
});

it('caches pass-through outputs and follows reconnections to older data', () => {
  const older = vtkConeSource.newInstance({ resolution: 4 });
  const newer = vtkConeSource.newInstance({ resolution: 8 });
  older.update();
  newer.update();

  const append = vtkAppendPolyData.newInstance();
  append.setInputConnection(newer.getOutputPort());
  const writer = newFilter();
  let writes = 0;
  writer.requestData = ([polyData], output) => {
    writes++;
    output[0] = `file ${writes}: ${polyData.getNumberOfPoints()} points`;
  };
  writer.setInputConnection(append.getOutputPort());
  expect(writer.getOutputData()).toBe('file 1: 9 points');
  expect(writer.getOutputData()).toBe('file 1: 9 points');

  append.setInputConnection(older.getOutputPort());
  append.update();
  expect(writer.getOutputData()).toBe('file 2: 5 points');
  expect(writer.getOutputData()).toBe('file 2: 5 points');
});

it('notices an older dataset through a custom connection after an input read', () => {
  const older = newFilter().getOutputData();
  let current = newFilter().getOutputData();
  const consumer = newFilter();
  consumer.setInputConnection(() => current);
  expect(consumer.getOutputData().input).toBe(current);

  current = older;
  expect(consumer.getInputData()).toBe(older);
  expect(consumer.getOutputData().input).toBe(older);
});
