/**
 * Whether an image can be drawn. Its point scalars can arrive after it is set
 * on a mapper, and a deleted image has no point data.
 */
export function hasScalars(image) {
  return !!image?.getPointData()?.getScalars();
}

/**
 * The images that a mapper draws, each with its input port, which also selects
 * its property.
 */
export function getDrawableInputs(mapper) {
  const inputs = [];
  const numberOfInputs = mapper.getNumberOfInputPorts();
  for (let inputIndex = 0; inputIndex < numberOfInputs; ++inputIndex) {
    const imageData = mapper.getInputData(inputIndex);
    if (hasScalars(imageData)) {
      inputs.push({ imageData, inputIndex });
    }
  }
  return inputs;
}

/** The images set on a mapper, without empty ports and deleted images. */
export function getImages(mapper) {
  return Array.from({ length: mapper.getNumberOfInputPorts() }, (_, port) =>
    mapper.getInputData(port)
  ).filter((image) => image && !image.isDeleted());
}

/**
 * The image that gives a mapper its bounds: the one of the first port, which
 * can still wait for its scalars. When that one is missing or has no points,
 * it is the first one with scalars, or else the first one with points.
 */
export function getGeometryImage(mapper) {
  const numberOfInputs = mapper.getNumberOfInputPorts();
  let imageWithPoints = null;
  for (let port = 0; port < numberOfInputs; ++port) {
    const image = mapper.getInputData(port);
    const hasPoints =
      image && !image.isDeleted() && image.getNumberOfPoints() > 0;
    if (hasScalars(image) || (port === 0 && hasPoints)) {
      return image;
    }
    if (hasPoints) {
      imageWithPoints ??= image;
    }
  }
  return imageWithPoints;
}
