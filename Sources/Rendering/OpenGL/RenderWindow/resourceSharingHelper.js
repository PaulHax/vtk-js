import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import HalfFloat from 'vtk.js/Sources/Common/Core/HalfFloat';
import { InterpolationType } from 'vtk.js/Sources/Rendering/Core/ImageProperty/Constants';
import vtkOpenGLTexture from 'vtk.js/Sources/Rendering/OpenGL/Texture';
import { Filter } from 'vtk.js/Sources/Rendering/OpenGL/Texture/Constants';
import isExactInHalfFloat from 'vtk.js/Sources/Rendering/OpenGL/Texture/isExactInHalfFloat';
import supportsNorm16Linear from 'vtk.js/Sources/Rendering/OpenGL/Texture/supportsNorm16Linear';

const { VtkDataTypes } = vtkDataArray;
const { MAX_FINITE_HALF_FLOAT } = HalfFloat;

// See typescript header for documentation

export function getTransferFunctionsHash(
  transferFunctions,
  useIndependentComponents,
  numberOfComponents
) {
  return transferFunctions.length > 0
    ? `${transferFunctions
        .map((tf) => tf?.getMTime() ?? 'x')
        .join('/')}-${useIndependentComponents}-${numberOfComponents}`
    : '0';
}

export function getImageDataHash(image, scalars) {
  // Don't use the image data, as the scalars will define the texture
  // If using the image data in the hash, it will cause issues when two image data
  // using the same scalars are in the same mapper (for example the VolumeMapper)
  return `${scalars.getMTime()}`;
}

// Data type of the scalars that each texture was created for. A texture that an
// application registered itself has none.
const scalarTypes = new WeakMap();

function createScalarTexture(openGLRenderWindow, filter, uploadOptions) {
  const texture = vtkOpenGLTexture.newInstance();
  texture.setOpenGLRenderWindow(openGLRenderWindow);
  // Use norm16 for scalar texture if the extension is available
  // and linear filtering works (filter is set at render time)
  texture.setOglNorm16Ext(
    supportsNorm16Linear()
      ? openGLRenderWindow.getContext().getExtension('EXT_texture_norm16')
      : null
  );
  // With linear filters, the upload takes a format that this device can filter
  texture.setMinificationFilter(filter);
  texture.setMagnificationFilter(filter);
  texture.set({ _exactNearest: filter === Filter.NEAREST }, true);
  texture.resetFormatAndType();
  texture.create3DFilterableFromDataArray(uploadOptions);
  scalarTypes.set(texture, uploadOptions.dataArray.getDataType());
  return texture;
}

// Whether the device can filter exact storage of the scalars: norm16 for 16 bit
// integers when it filters, float32 otherwise
function canFilterExactStorage(openGLRenderWindow, scalars) {
  const gl = openGLRenderWindow.getContext();
  const dataType = scalars.getDataType();
  const isShort =
    dataType === VtkDataTypes.SHORT || dataType === VtkDataTypes.UNSIGNED_SHORT;
  if (
    isShort &&
    supportsNorm16Linear() &&
    gl.getExtension('EXT_texture_norm16')
  ) {
    return true;
  }
  return !!gl.getExtension('OES_texture_float_linear');
}

const overflowsHalfFloat = (scalars) =>
  Array.from({ length: scalars.getNumberOfComponents() }, (_, component) =>
    scalars
      .getRange(component)
      .some((value) => Math.abs(value) > MAX_FINITE_HALF_FLOAT)
  ).includes(true);

// Hash of storage that was not current when its scalars were last requested.
// Updated extents hold only later changes, so it needs all the scalars.
const OUTDATED = 'outdated';

// Core objects of the exact storage of scalars on devices that cannot filter it.
// The scalars themselves are the core object of the storage that is filtered.
const exactCoreObjects = new WeakMap();

function getExactCoreObject(scalars) {
  if (!exactCoreObjects.has(scalars)) {
    exactCoreObjects.set(scalars, {});
  }
  return exactCoreObjects.get(scalars);
}

export function canReuseScalarTexture(openGLRenderWindow, imageData, texture) {
  if (!texture?.getHandle()) {
    return false;
  }
  const scalars = imageData.getPointData().getScalars();
  const shared = openGLRenderWindow.getGraphicsResourceForObject(scalars);
  return (
    shared?.oglObject === texture ||
    !shared?.oglObject?.getHandle() ||
    scalarTypes.has(shared.oglObject) ||
    shared.hash !== getImageDataHash(imageData, scalars)
  );
}

export function updateScalarTexture({
  openGLRenderWindow,
  imageData,
  property,
  preferSizeOverAccuracy,
}) {
  const scalars = imageData.getPointData().getScalars();
  const hash = getImageDataHash(imageData, scalars);
  const [width, height, depth] = imageData.getDimensions();
  const upload = { width, height, depth, dataArray: scalars };
  const getStorage = (coreObject) => {
    const resource =
      openGLRenderWindow.getGraphicsResourceForObject(coreObject);
    return resource?.oglObject?.getHandle() ? resource : null;
  };
  const getStorages = () =>
    [scalars, exactCoreObjects.get(scalars)].map(getStorage).filter(Boolean);
  // Storage for another data type may not take these values, and its precision
  // was chosen for others
  const dataType = scalars.getDataType();
  const fitsDataType = ({ oglObject }) =>
    (scalarTypes.get(oglObject) ?? dataType) === dataType;

  const updatedExtents = property?.getUpdatedExtents() ?? [];
  if (updatedExtents.length) {
    property.setUpdatedExtents([]);
    getStorages()
      .filter((storage) => storage.hash !== OUTDATED && fitsDataType(storage))
      .forEach((storage) => {
        storage.oglObject.create3DFilterableFromDataArray({
          ...upload,
          // Exact storage stays exact for callers that accept less
          preferSizeOverAccuracy:
            preferSizeOverAccuracy && storage.oglObject.useHalfFloat(),
          updatedExtents,
        });
        // A patched texture also matches the current scalars for every user
        openGLRenderWindow.setGraphicsResourceForObject(
          storage.coreObject,
          storage.oglObject,
          hash
        );
      });
  }

  const current = getStorage(scalars);
  const isCurrent = current?.hash === hash;
  const isOwn = isCurrent && scalarTypes.has(current.oglObject);
  // Storage of the current scalars that is not half float suits every mapper
  if (isOwn && !current.oglObject.useHalfFloat()) {
    return current;
  }
  getStorages()
    .filter((storage) => storage.hash !== hash)
    .forEach((storage) =>
      openGLRenderWindow.setGraphicsResourceForObject(
        storage.coreObject,
        storage.oglObject,
        OUTDATED
      )
    );
  // A texture that an application registered itself is drawn as it is
  if (isCurrent && !isOwn) {
    return current;
  }

  // On a device that cannot filter exact storage, mappers that do not prefer
  // size share a second, exact texture if half float would clamp the values, or
  // may round them for nearest sampling. They do not filter it. All other
  // mappers share the texture of the scalars.
  const isUnfiltered =
    !preferSizeOverAccuracy &&
    !isExactInHalfFloat(scalars) &&
    !canFilterExactStorage(openGLRenderWindow, scalars) &&
    (property?.getInterpolationType() === InterpolationType.NEAREST ||
      overflowsHalfFloat(scalars));
  const coreObject = isUnfiltered ? getExactCoreObject(scalars) : scalars;

  const cached = getStorages().find(
    (storage) => storage.coreObject === coreObject && fitsDataType(storage)
  );
  const isHalfFloat = !!cached?.oglObject.useHalfFloat();
  // Mappers sharing the scalars get the most accurate storage any of them
  // needs: a half float texture is replaced by exact storage when a caller
  // needs it, and exact storage stays exact for callers that accept less.
  // Half float stays when the device cannot filter exact storage.
  const isTooCoarse =
    isHalfFloat &&
    !preferSizeOverAccuracy &&
    !isExactInHalfFloat(scalars) &&
    canFilterExactStorage(openGLRenderWindow, scalars);
  const texture =
    cached?.hash === hash && !isTooCoarse
      ? cached.oglObject
      : createScalarTexture(
          openGLRenderWindow,
          isUnfiltered ? Filter.NEAREST : Filter.LINEAR,
          {
            ...upload,
            preferSizeOverAccuracy:
              preferSizeOverAccuracy && (!cached || isHalfFloat),
          }
        );
  openGLRenderWindow.setGraphicsResourceForObject(coreObject, texture, hash);
  return openGLRenderWindow.getGraphicsResourceForObject(coreObject);
}

export default {
  getTransferFunctionsHash,
  getImageDataHash,
  canReuseScalarTexture,
  updateScalarTexture,
};
