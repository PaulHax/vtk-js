import {
  buildTable,
  createComponentReader,
  getLookupKey,
  getPointArray,
  lookupTable,
  objectKey,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/helpers';

export const TUPLE_LENGTH = 16;

function getArray(poly, name, components, count) {
  const array = getPointArray(poly, name);
  return array &&
    (components === null || array.getNumberOfComponents() === components) &&
    array.getNumberOfTuples() >= count
    ? array
    : null;
}

function getColorSource(mapper, poly, count) {
  if (!mapper.getScalarVisibility()) {
    return { key: [false], direct: null, mapped: false };
  }
  const directName = mapper.getDirectColorArray();
  if (directName) {
    const direct = getArray(poly, directName, 4, count);
    if (!(direct?.getData() instanceof Float32Array)) {
      throw new Error(
        'directColorArray requires one Float32 RGBA tuple per point.'
      );
    }
    return { key: ['direct', ...objectKey(direct)], direct, mapped: false };
  }
  const args = [
    mapper.getScalarMode(),
    mapper.getArrayAccessMode(),
    mapper.getReferenceByName('arrayId'),
    mapper.getColorByArrayName(),
  ];
  const { scalars, cellFlag } = mapper.getAbstractScalars(poly, ...args);
  return {
    key: [
      ...args,
      ...objectKey(scalars),
      ...objectKey(scalars ? mapper.getLookupTable() : null),
      mapper.getUseLookupTableScalarRange(),
      ...mapper.getScalarRange(),
      mapper.getColorMode(),
      mapper.getFieldDataTupleId(),
    ],
    direct: null,
    mapped: !!scalars && !cellFlag,
  };
}

export function describeAttributes(mapper, poly) {
  const points = poly.getPoints();
  const count = points.getNumberOfPoints();
  const anisotropic = mapper.getAnisotropic();
  const scale = getArray(
    poly,
    mapper.getScaleArray(),
    anisotropic ? 3 : null,
    count
  );
  const rotation = anisotropic
    ? getArray(poly, mapper.getRotationArray(), 4, count)
    : null;
  const opacity = getArray(poly, mapper.getOpacityArray(), null, count);
  const color = getColorSource(mapper, poly, count);
  const scaleLookup = [
    mapper.getScaleArrayComponent(),
    mapper.getScaleFunction(),
    mapper.getScaleTableSize(),
  ];
  const opacityLookup = [
    mapper.getOpacityArrayComponent(),
    mapper.getScalarOpacityFunction(),
    mapper.getOpacityTableSize(),
  ];
  return {
    count,
    points,
    scale,
    rotation,
    opacity,
    color,
    anisotropic,
    scaleLookup,
    opacityLookup,
    shiftEnabled: mapper.getCoordinateShiftAndScaleEnabled(),
    key: [
      poly,
      poly.getReferenceByName('mtime'),
      ...objectKey(points),
      anisotropic,
      ...getLookupKey(scale, ...scaleLookup),
      ...objectKey(rotation),
      ...getLookupKey(opacity, ...opacityLookup),
      ...color.key,
      mapper.getCoordinateShiftAndScaleEnabled(),
    ],
  };
}

function reader(array, [component, fn, size]) {
  if (!array) return () => 1;
  const read = createComponentReader(array, component);
  const table = buildTable(fn, size);
  return table ? (id) => lookupTable(table, read(id)) : read;
}

export function packAttributes(mapper, poly, attributes) {
  const { count, points, scale, rotation, opacity, color, anisotropic } =
    attributes;
  const shift = [0, 0, 0];
  if (attributes.shiftEnabled) {
    const bounds = points.getBounds();
    for (let axis = 0; axis < 3; axis++) {
      shift[axis] = bounds[axis * 2] / 2 + bounds[axis * 2 + 1] / 2;
    }
  }
  const position = points.getData();
  const positionComponents = points.getNumberOfComponents();
  const rotationValues = rotation?.getData();
  const scales = anisotropic ? scale?.getData() : null;
  const readScale = reader(anisotropic ? null : scale, attributes.scaleLookup);
  const readOpacity = reader(opacity, attributes.opacityLookup);
  let colors = color.direct;
  if (color.mapped) {
    mapper.mapScalars(poly, 1.0);
    colors = mapper.getColorMapColors();
  }
  const colorValues = colors?.getData();
  const normalizedColor = color.direct ? 1 : 1 / 255;
  const data = new Float32Array(count * TUPLE_LENGTH);
  for (let id = 0; id < count; id++) {
    const offset = id * TUPLE_LENGTH;
    for (let axis = 0; axis < 3; axis++) {
      data[offset + axis] =
        (axis < positionComponents
          ? position[id * positionComponents + axis]
          : 0) - shift[axis];
    }
    data[offset + 3] = readOpacity(id);
    const radius = readScale(id);
    data[offset + 4] = scales?.[id * 3] ?? radius;
    data[offset + 5] = scales?.[id * 3 + 1] ?? radius;
    data[offset + 6] = scales?.[id * 3 + 2] ?? radius;
    data[offset + 8] = rotationValues?.[id * 4] ?? 1;
    data[offset + 9] = rotationValues?.[id * 4 + 1] ?? 0;
    data[offset + 10] = rotationValues?.[id * 4 + 2] ?? 0;
    data[offset + 11] = rotationValues?.[id * 4 + 3] ?? 0;
    for (let channel = 0; channel < 4; channel++) {
      data[offset + 12 + channel] = colorValues
        ? colorValues[id * 4 + channel] * normalizedColor
        : 1;
    }
  }
  return { data, shift, hasColors: !!colors, hasOpacity: !!opacity };
}

export function instanceOrder(verts, pointOrder, count) {
  if (pointOrder) {
    const indices = pointOrder.getData();
    if (
      !(indices instanceof Uint32Array) ||
      pointOrder.getNumberOfComponents() !== 1 ||
      verts?.getNumberOfCells() ||
      indices.some((id) => id >= count)
    ) {
      throw new Error(
        'pointOrder requires one-component Uint32 input point ids and no verts cells.'
      );
    }
    return indices;
  }
  if (!verts?.getNumberOfCells()) {
    return null;
  }
  const cells = verts.getData();
  const indices = new Uint32Array(cells.length - verts.getNumberOfCells());
  for (let cell = 0, offset = 0; cell < cells.length;) {
    const size = cells[cell++];
    const next = cell + size;
    indices.set(cells.subarray(cell, next), offset);
    offset += size;
    cell = next;
  }
  if (indices.some((id) => id >= count)) {
    throw new Error('verts cells reference a point outside the input.');
  }
  return indices;
}
