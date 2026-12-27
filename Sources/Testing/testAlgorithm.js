import { it, expect } from 'vitest';
import macro from 'vtk.js/Sources/macros';
import vtkAppendPolyData from 'vtk.js/Sources/Filters/General/AppendPolyData';
import vtkConeSource from 'vtk.js/Sources/Filters/Sources/ConeSource';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkTransform from 'vtk.js/Sources/Common/Transform/Transform';
import vtkTriangleFilter from 'vtk.js/Sources/Filters/General/TriangleFilter';
import vtkTransformPolyDataFilter from 'vtk.js/Sources/Filters/General/TransformPolyDataFilter';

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

it('runs each consumer once after a producer rewrites its output in place', () => {
  const source = newFilter();
  let version = 0;
  source.requestData = (inputs, output) => {
    if (!output[0]) {
      output[0] = {};
      macro.obj(output[0], {});
    }
    output[0].version = ++version;
    output[0].modified();
  };
  const [consumer, sibling] = [0, 1].map(() => {
    const filter = newFilter();
    filter.executions = 0;
    filter.requestData = ([input], output) => {
      filter.executions++;
      output[0] = `version ${input.version}`;
    };
    filter.setInputConnection(source.getOutputPort());
    return filter;
  });
  expect(consumer.getOutputData()).toBe('version 1');

  source.modified();
  expect(consumer.getOutputData()).toBe('version 2');
  expect(consumer.getOutputData()).toBe('version 2');

  source.modified();
  source.update();
  expect(consumer.getOutputData()).toBe('version 3');

  source.modified();
  expect(sibling.getOutputData()).toBe('version 4');
  expect(consumer.getOutputData()).toBe('version 4');
  expect(sibling.getOutputData()).toBe('version 4');
  expect(consumer.executions).toBe(4);
  expect(sibling.executions).toBe(1);
  expect(version).toBe(4);
});

it('updates every consumer sharing arrays with a source that reuses its output', () => {
  const cone = vtkConeSource.newInstance();
  const filters = [0, 1].map(() => {
    const filter = vtkTransformPolyDataFilter.newInstance();
    filter.setTransform(vtkTransform.newInstance());
    filter.setInputConnection(cone.getOutputPort());
    return filter;
  });
  const getMaxX = (filter) => filter.getOutputData().getBounds()[1];
  expect(filters.map(getMaxX)).toEqual([0.5, 0.5]);

  // The first pull rewrites the cells both outputs share with the cone.
  cone.setHeight(3);
  expect(filters.map(getMaxX)).toEqual([1.5, 1.5]);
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

  // Without a connection the last result stays
  consumer.setInputConnection(null);
  expect(consumer.getOutputData()).toBe(output);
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

it('runs a filter once that its producer updates during a request', () => {
  const [producer, consumer] = [newFilter(), newFilter()];
  consumer.setInputConnection(producer.getOutputPort());
  const executions = { producer: 0, consumer: 0 };
  producer.requestData = ([input], output) => {
    executions.producer++;
    output[0] = { name: input.name };
    macro.obj(output[0], {});
    consumer.update();
  };
  consumer.requestData = ([input], output) => {
    executions.consumer++;
    output[0] = `consumed ${input.name}`;
  };

  ['first', 'second'].forEach((name, index) => {
    const input = { name };
    macro.obj(input, {});
    producer.setInputData(input);
    expect(consumer.getOutputData()).toBe(`consumed ${name}`);
    expect(consumer.getOutputData()).toBe(`consumed ${name}`);
    expect(executions).toEqual({ producer: index + 1, consumer: index + 1 });
  });
});

it('runs a filter again that a listener changed during its request', () => {
  const cone = vtkConeSource.newInstance({ height: 1, radius: 1 });
  const getHeight = () => {
    const [xMin, xMax] = cone.getOutputData().getBounds();
    return xMax - xMin;
  };
  expect(getHeight()).toBeCloseTo(1);

  // The source sets the polygons last
  const polys = cone.getOutputData().getPolys();
  polys.onModified(() => {
    if (polys.getNumberOfCells()) {
      cone.setHeight(2 * cone.getRadius());
    }
  });
  cone.setRadius(3);
  cone.update();
  expect(cone.getHeight()).toBe(6);
  expect(getHeight()).toBeCloseTo(6);
});

it('runs a filter again whose producer ran during its request', () => {
  const source = newFilter();
  let version = 0;
  source.requestData = (inputs, output) => {
    output[0] ??= macro.obj({}, {});
    output[0].version = ++version;
    output[0].modified();
  };
  const consumer = newFilter();
  consumer.setInputConnection(source.getOutputPort());
  let isChanging = true;
  consumer.requestData = ([input], output) => {
    output[0] = macro.obj({ version: input.version }, {});
    if (isChanging) {
      isChanging = false;
      source.modified();
      source.update();
    }
  };
  consumer.update();
  expect(version).toBe(2);
  expect(consumer.getOutputData().version).toBe(2);
});

it('can be deleted during its request', () => {
  const producer = newFilter();
  const consumer = newFilter();
  consumer.setInputConnection(producer.getOutputPort());
  consumer.requestData = () => consumer.delete();
  consumer.update();
  expect(consumer.isDeleted()).toBe(true);
});

it('repeats a request that threw while its output is out of date', () => {
  const [first, second] = [0, 1].map(() => newFilter().getOutputData());
  const consumer = newFilter();
  consumer.setInputData(first);
  consumer.update();

  const { requestData } = consumer;
  consumer.requestData = () => {
    throw new Error('request failed');
  };
  consumer.setInputData(second);
  expect(() => consumer.update()).toThrow('request failed');
  expect(() => consumer.update()).toThrow('request failed');

  consumer.requestData = requestData;
  expect(consumer.getOutputData().input).toBe(second);
});

it('hands out the output of a request that threw after it was made', () => {
  const filter = newFilter();
  filter.setInputData(newFilter().getOutputData());
  filter.requestData = (inputs, output) => {
    output[0] = vtkPolyData.newInstance();
    throw new Error('request failed');
  };
  expect(() => filter.update()).toThrow('request failed');
  expect(filter.getOutputData().getNumberOfPoints()).toBe(0);

  filter.modified();
  expect(() => filter.update()).toThrow('request failed');
});

it('runs a filter once that reads several steps of its source', () => {
  const source = newFilter();
  let step = 0;
  source.requestData = (inputs, output) => {
    output[0] = macro.obj({ step }, {});
  };
  const setStep = (value) => {
    step = value;
    source.modified();
  };
  const consumer = newFilter();
  consumer.setInputConnection(source.getOutputPort());
  let runs = 0;
  consumer.requestData = (inputs, output) => {
    runs++;
    const steps = [1, 3].map((value) => {
      setStep(value);
      return source.getOutputData().step;
    });
    output[0] = macro.obj({ steps }, {});
  };
  [1, 2].forEach((expectedRuns) => {
    expect(consumer.getOutputData().steps).toEqual([1, 3]);
    consumer.update();
    expect(runs).toBe(expectedRuns);
    setStep(2);
  });
});

it('keeps its last output when its input connection is taken away', () => {
  const triangles = vtkTriangleFilter.newInstance();
  triangles.setInputConnection(vtkConeSource.newInstance().getOutputPort());
  const output = triangles.getOutputData();
  const numberOfPolys = output.getNumberOfPolys();
  expect(numberOfPolys).toBeGreaterThan(0);

  triangles.setInputConnection(null);
  expect(triangles.getOutputData()).toBe(output);
  expect(output.getNumberOfPolys()).toBe(numberOfPolys);
});

it('asks a filter for its output until that is up to date', () => {
  // Like a filter whose worker answers after the request
  let answer;
  const filter = newFilter();
  filter.requestData = (inputs, output) => {
    output[0] = answer ?? output[0];
  };
  filter.setInputData(newFilter().getOutputData());
  filter.update();
  const first = macro.obj({}, {});
  answer = first;
  expect(filter.getOutputData()).toBe(first);

  answer = undefined;
  filter.modified();
  expect(filter.getOutputData()).toBe(first);
  answer = macro.obj({}, {});
  expect(filter.getOutputData()).toBe(answer);
});

it('fills its output again when it returns to an input after a request that threw', () => {
  const [good, bad] = [4, 8].map((resolution) =>
    vtkConeSource.newInstance({ resolution })
  );
  const filter = newFilter();
  filter.requestData = ([input], output) => {
    output[0] = output[0]?.initialize() ?? vtkPolyData.newInstance();
    if (input === bad.getOutputData()) {
      throw new Error('request failed');
    }
    output[0].shallowCopy(input);
  };

  filter.setInputConnection(good.getOutputPort());
  expect(filter.getOutputData().getNumberOfPoints()).toBe(5);
  filter.setInputConnection(bad.getOutputPort());
  expect(() => filter.update()).toThrow('request failed');
  filter.setInputConnection(good.getOutputPort());
  expect(filter.getOutputData().getNumberOfPoints()).toBe(5);
});
