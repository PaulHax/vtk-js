import {
  buildTable,
  createComponentReader,
  getLookupKey,
  getPointArray,
  lookupTable,
  objectKey,
} from 'vtk.js/Sources/Rendering/Core/PointGaussianMapper/helpers';

export const TUPLE_LENGTH = 16;
export const COMPACT_SPRITE_TUPLE_LENGTH = 4;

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

function coordinateShift(attributes) {
  const shift = [0, 0, 0];
  if (attributes.shiftEnabled) {
    const bounds = attributes.points.getBounds();
    for (let axis = 0; axis < 3; axis++) {
      shift[axis] = bounds[axis * 2] / 2 + bounds[axis * 2 + 1] / 2;
    }
  }
  return shift;
}

// The colors, and the number of values from one point to the next. That is zero
// for a single mapped tuple, which colors every point. Any other number of
// mapped tuples below the number of points colors none.
function mapColors(mapper, poly, { count, color }) {
  if (color.direct) return { colors: color.direct, stride: 4 };
  if (color.mapped) {
    mapper.mapScalars(poly, 1.0);
    const colors = mapper.getColorMapColors();
    const tuples = colors?.getNumberOfTuples() ?? 0;
    if (tuples >= count) return { colors, stride: 4 };
    if (tuples === 1) return { colors, stride: 0 };
  }
  return { colors: null, stride: 0 };
}

// Simple sprites never read Gaussian scale or rotation. The mapper's scalar
// color path produces byte RGBA, so it can share the fourth position word.
export function packCompactSprites(mapper, poly, attributes) {
  const { count, points } = attributes;
  const shift = coordinateShift(attributes);
  const position = points.getData();
  const { colors, stride } = mapColors(mapper, poly, attributes);
  const rgba = colors?.getData();
  if (
    colors &&
    (!(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) ||
      colors.getNumberOfComponents() !== 4)
  ) {
    return null;
  }
  const data = new Uint32Array(count * COMPACT_SPRITE_TUPLE_LENGTH);
  const xyz = new Float32Array(data.buffer);
  // Bitwise AND of all alphas: 255 when every color is opaque.
  let alphas = 255;
  for (
    let id = 0, point = 0, tuple = 0, offset = 0;
    id < count;
    id++, point += 3, tuple += stride, offset += 4
  ) {
    xyz[offset] = position[point] - shift[0];
    xyz[offset + 1] = position[point + 1] - shift[1];
    xyz[offset + 2] = position[point + 2] - shift[2];
    if (rgba) {
      data[offset + 3] =
        rgba[tuple] |
        (rgba[tuple + 1] << 8) |
        (rgba[tuple + 2] << 16) |
        (rgba[tuple + 3] << 24);
      alphas &= rgba[tuple + 3];
    }
  }
  return {
    data,
    shift,
    hasColors: !!colors,
    hasOpacity: false,
    opaqueColors: alphas === 255,
  };
}

export function packAttributes(mapper, poly, attributes) {
  const { count, points, scale, rotation, opacity, color, anisotropic } =
    attributes;
  const shift = coordinateShift(attributes);
  const [shiftX, shiftY, shiftZ] = shift;
  const position = points.getData();
  const positionComponents = points.getNumberOfComponents();
  const rotations = rotation?.getData();
  const scales = anisotropic ? scale?.getData() : null;
  const readScale = reader(anisotropic ? null : scale, attributes.scaleLookup);
  const readOpacity = reader(opacity, attributes.opacityLookup);
  const { colors, stride } = mapColors(mapper, poly, attributes);
  const rgba = colors?.getData();
  const normalizedColor = color.direct ? 1 : 1 / 255;
  const data = new Float32Array(count * TUPLE_LENGTH);
  for (let id = 0, offset = 0; id < count; id++, offset += TUPLE_LENGTH) {
    const xyz = id * positionComponents;
    data[offset] = position[xyz] - shiftX;
    data[offset + 1] =
      (positionComponents > 1 ? position[xyz + 1] : 0) - shiftY;
    data[offset + 2] =
      (positionComponents > 2 ? position[xyz + 2] : 0) - shiftZ;
    data[offset + 3] = readOpacity(id);
    if (scales) {
      data[offset + 4] = scales[id * 3];
      data[offset + 5] = scales[id * 3 + 1];
      data[offset + 6] = scales[id * 3 + 2];
    } else {
      const radius = readScale(id);
      data[offset + 4] = radius;
      data[offset + 5] = radius;
      data[offset + 6] = radius;
    }
    if (rotations) {
      data[offset + 8] = rotations[id * 4];
      data[offset + 9] = rotations[id * 4 + 1];
      data[offset + 10] = rotations[id * 4 + 2];
      data[offset + 11] = rotations[id * 4 + 3];
    } else {
      data[offset + 8] = 1;
    }
    if (rgba) {
      const tuple = id * stride;
      data[offset + 12] = rgba[tuple] * normalizedColor;
      data[offset + 13] = rgba[tuple + 1] * normalizedColor;
      data[offset + 14] = rgba[tuple + 2] * normalizedColor;
      data[offset + 15] = rgba[tuple + 3] * normalizedColor;
    } else {
      data[offset + 12] = 1;
      data[offset + 13] = 1;
      data[offset + 14] = 1;
      data[offset + 15] = 1;
    }
  }
  return { data, shift, hasColors: !!colors, hasOpacity: !!opacity };
}

function allBelow(ids, count) {
  for (let i = 0; i < ids.length; i++) {
    if (ids[i] >= count) return false;
  }
  return true;
}

// Whether the cells list every point once, in order, as readers write them.
function listsPointsInOrder(cells, count) {
  let next = 0;
  for (let i = 0; i < cells.length;) {
    const end = i + cells[i] + 1;
    for (i++; i < end; i++, next++) {
      if (cells[i] !== next) return false;
    }
  }
  return next === count;
}

// The point ids to draw, or null to draw every point once, in order.
export function instanceOrder(verts, pointOrder, count) {
  if (pointOrder) {
    const indices = pointOrder.getData();
    if (
      !(indices instanceof Uint32Array) ||
      pointOrder.getNumberOfComponents() !== 1 ||
      verts?.getNumberOfCells() ||
      !allBelow(indices, count)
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
  if (listsPointsInOrder(cells, count)) {
    return null;
  }
  const indices = new Uint32Array(cells.length - verts.getNumberOfCells());
  for (let i = 0, next = 0; i < cells.length;) {
    const end = i + cells[i] + 1;
    for (i++; i < end; i++, next++) {
      indices[next] = cells[i];
    }
  }
  if (!allBelow(indices, count)) {
    throw new Error('verts cells reference a point outside the input.');
  }
  return indices;
}
