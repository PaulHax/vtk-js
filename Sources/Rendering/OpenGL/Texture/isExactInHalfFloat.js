import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';

const { VtkDataTypes } = vtkDataArray;

/**
 * Whether all values are in [-2048, 2048], where half float stores every
 * integer exactly.
 * @param {vtkDataArray} dataArray
 * @return {boolean}
 */
export function isInExactHalfFloatRange(dataArray) {
  const numberOfComponents = dataArray.getNumberOfComponents();
  for (let c = 0; c < numberOfComponents; c++) {
    const [min, max] = dataArray.getRange(c);
    if (min < -2048 || max > 2048) {
      return false;
    }
  }
  return true;
}

/**
 * Float data in the exact range can still hold values that half float rounds,
 * such as 1 + 2 ** -11, so the range only settles integer data.
 * @param {vtkDataArray} dataArray
 * @return {boolean}
 */
export default function isExactInHalfFloat(dataArray) {
  const dataType = dataArray.getDataType();
  return (
    dataType !== VtkDataTypes.FLOAT &&
    dataType !== VtkDataTypes.DOUBLE &&
    isInExactHalfFloatRange(dataArray)
  );
}
