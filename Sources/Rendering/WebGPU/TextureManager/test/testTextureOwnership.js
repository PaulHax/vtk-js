import { describe, expect, it, vi } from 'vitest';

import vtkDataArray from 'vtk.js/Sources/Common/Core/DataArray';
import vtkImageData from 'vtk.js/Sources/Common/DataModel/ImageData';
import vtkWebGPUTextureManager from 'vtk.js/Sources/Rendering/WebGPU/TextureManager';

function createImageData(values) {
  const scalars = vtkDataArray.newInstance({
    name: 'Scalars',
    values,
    numberOfComponents: 1,
  });
  const imageData = vtkImageData.newInstance();
  imageData.setDimensions(values.length, 1, 1);
  imageData.getPointData().setScalars(scalars);
  return imageData;
}

function createFakeTexture(req) {
  let destroyed = false;
  return {
    format: req.format,
    getFormat: () => req.format,
    getWidth: () => req.width,
    getHeight: () => req.height,
    getDepth: () => req.depth,
    getMipLevel: () => req.mipLevel ?? 0,
    getUsage: () => req.usage,
    getHandle: () => (destroyed ? null : {}),
    writeImageData: vi.fn(),
    writeSubImageData: vi.fn(() => true),
    generateMipmaps: () => {},
    destroy: vi.fn(() => {
      destroyed = true;
    }),
  };
}

// A device with a real hash cache and a submit that runs the deferred
// callbacks. Created textures are recorded.
function createDevice(features) {
  const cache = new Map();
  let callbacks = [];
  const created = [];
  const textureManager = vtkWebGPUTextureManager.newInstance();
  const device = {
    created,
    hasFeature: (name) => features.includes(name),
    hasCachedObject: (hash) => cache.get(hash),
    getCachedObject: (hash, creator, ...args) => {
      if (!cache.has(hash)) {
        cache.set(hash, creator(...args));
      }
      return cache.get(hash);
    },
    removeCachedObject: (value) => {
      cache.forEach((entry, key) => {
        if (entry === value) {
          cache.delete(key);
        }
      });
    },
    afterNextSubmit: (callback) => callbacks.push(callback),
    submit: () => {
      const pending = callbacks;
      callbacks = [];
      pending.forEach((callback) => callback());
    },
    getTextureManager: () => ({
      getTexture: (req) =>
        device.getCachedObject(req.hash, () => {
          const texture = createFakeTexture(req);
          created.push(texture);
          return texture;
        }),
    }),
  };
  textureManager.setDevice(device);
  return { device, textureManager };
}

describe('vtkWebGPUTextureManager texture ownership', () => {
  it('destroys a replaced texture after its last owner changes', () => {
    const { device, textureManager } = createDevice([]);
    const imageData = createImageData(new Float32Array([0, 1]));
    const ownerA = {};
    const ownerB = {};

    const first = textureManager.getTextureForImageData(imageData, {
      owner: ownerA,
    });
    expect(
      textureManager.getTextureForImageData(imageData, { owner: ownerB })
    ).toBe(first);

    // A different image makes owner A change texture. Owner B still holds
    // the first texture.
    textureManager.getTextureForImageData(
      createImageData(new Float32Array([2, 3, 4])),
      { owner: ownerA }
    );
    device.submit();
    expect(first.destroy).not.toHaveBeenCalled();

    textureManager.releaseTexture(ownerB);
    expect(first.destroy).not.toHaveBeenCalled();
    device.submit();
    expect(first.destroy).toHaveBeenCalledOnce();
  });

  it('never destroys a texture that a caller got without an owner', () => {
    const { device, textureManager } = createDevice([]);
    const imageData = createImageData(new Float32Array([0, 1]));
    const owner = {};

    const texture = textureManager.getTextureForImageData(imageData, {
      owner,
    });
    textureManager.getTextureForImageData(imageData);
    textureManager.releaseTexture(owner);
    device.submit();

    expect(texture.destroy).not.toHaveBeenCalled();
  });

  it('shares one float32 texture after the values stop fitting half float', () => {
    const { device, textureManager } = createDevice([
      'float32-filterable',
      'texture-formats-tier1',
    ]);
    const imageData = createImageData(new Int16Array([0, 1, 2, 3]));
    const scalars = imageData.getPointData().getScalars();
    const values = scalars.getData();
    const ownerA = {};
    const ownerB = {};

    const halfFloatTexture = textureManager.getTextureForImageData(imageData, {
      owner: ownerA,
    });
    expect(halfFloatTexture.getFormat()).toBe('r16float');
    textureManager.getTextureForImageData(imageData, { owner: ownerB });

    // Owner A receives a value that half float cannot hold.
    values[0] = 5000;
    scalars.modified();
    const promotedTexture = textureManager.getTextureForImageData(imageData, {
      owner: ownerA,
      updatedExtents: [[0, 0, 0, 0, 0, 0]],
    });
    expect(promotedTexture.getFormat()).toBe('r32float');

    // Owner B renders later, after one more update whose values fit half
    // float. It uses the same float32 texture instead of a new copy.
    values[1] = 7;
    scalars.modified();
    const textureB = textureManager.getTextureForImageData(imageData, {
      owner: ownerB,
      updatedExtents: [[1, 1, 0, 0, 0, 0]],
    });
    expect(textureB).toBe(promotedTexture);
    expect(promotedTexture.writeImageData).toHaveBeenCalledOnce();
    expect(device.created).toHaveLength(2);

    device.submit();
    expect(halfFloatTexture.destroy).toHaveBeenCalledOnce();
    expect(promotedTexture.destroy).not.toHaveBeenCalled();
  });

  it('patches only the texture from the last request of the owner', () => {
    const { device, textureManager } = createDevice([]);
    const imageData = createImageData(new Float32Array([0, 1]));
    const scalars = imageData.getPointData().getScalars();
    const owner = {};
    const updatedExtents = [[1, 1, 0, 0, 0, 0]];
    const existingTexture = textureManager.getTextureForImageData(
      createImageData(new Float32Array([2, 3])),
      { owner: {} }
    );
    const texture = textureManager.getTextureForImageData(imageData, { owner });

    scalars.modified();
    textureManager.getTextureForImageData(imageData, {
      owner,
      existingTexture,
      updatedExtents,
    });
    expect(texture.writeSubImageData).toHaveBeenCalledOnce();
    expect(texture.writeImageData).not.toHaveBeenCalled();

    // The extents do not cover the changes that an owner missed after it
    // released the texture.
    textureManager.releaseTexture(owner);
    scalars.modified();
    textureManager.getTextureForImageData(imageData, {
      owner,
      existingTexture: texture,
      updatedExtents,
    });
    expect(texture.writeSubImageData).toHaveBeenCalledOnce();
    expect(texture.writeImageData).toHaveBeenCalledOnce();
    device.submit();
    expect(texture.destroy).not.toHaveBeenCalled();
  });

  it('writes a full upload into the live texture of the data array', () => {
    const { device, textureManager } = createDevice([]);
    const imageData = createImageData(new Float32Array([0, 1]));
    const owner = {};

    const first = textureManager.getTextureForImageData(imageData, { owner });
    imageData.getPointData().getScalars().modified();
    const second = textureManager.getTextureForImageData(imageData, {
      owner,
    });

    expect(second).toBe(first);
    expect(first.writeImageData).toHaveBeenCalledOnce();
    expect(device.created).toHaveLength(1);
  });
});

describe('vtkWebGPUTextureManager streamed data arrays', () => {
  const updatedExtents = [[1, 1, 0, 0, 0, 0]];

  // Some streams make a new data array for each update.
  function setScalars(imageData, values) {
    imageData
      .getPointData()
      .setScalars(vtkDataArray.newInstance({ name: 'Scalars', values }));
  }

  it('patches the texture when a new data array has the same values array', () => {
    const { device, textureManager } = createDevice([]);
    const values = new Float32Array([0, 1]);
    const imageData = createImageData(values);
    const owner = {};

    const texture = textureManager.getTextureForImageData(imageData, { owner });
    for (let update = 1; update <= 3; update++) {
      setScalars(imageData, values);
      textureManager.getTextureForImageData(imageData, {
        owner,
        updatedExtents,
      });
      expect(texture.writeSubImageData).toHaveBeenCalledTimes(update);
    }
    expect(texture.writeImageData).not.toHaveBeenCalled();
    expect(device.created).toHaveLength(1);
  });

  it.each([
    ['nobody else', []],
    ['another owner', [{ owner: {} }]],
    ['a caller without an owner', [{}]],
  ])(
    'writes only the extents of a new data array when %s shows the image too',
    (name, others) => {
      const { device, textureManager } = createDevice([]);
      const imageData = createImageData(new Float32Array([0, 1]));
      const users = [{ owner: {} }, ...others];
      const request = (options) =>
        textureManager.getTextureForImageData(imageData, options);

      const [texture] = users.map(request);
      setScalars(imageData, new Float32Array([0, 2]));
      users.forEach((user) =>
        expect(request({ ...user, updatedExtents })).toBe(texture)
      );
      expect(texture.writeSubImageData).toHaveBeenCalled();
      expect(texture.writeImageData).not.toHaveBeenCalled();
      expect(device.created).toHaveLength(1);
    }
  );

  it.each(['before', 'after'])(
    'keeps the texture of a data array that another image shows too, %s it',
    (order) => {
      const { textureManager } = createDevice([]);
      const imageData = createImageData(new Float32Array([0, 1]));
      const scalars = imageData.getPointData().getScalars();
      const otherImage = createImageData(new Float32Array([0, 1]));
      otherImage.getPointData().setScalars(scalars);
      const owner = {};

      const requests = [
        [otherImage, { owner: {} }],
        [imageData, { owner }],
      ];
      const [texture, sameTexture] = (
        order === 'before' ? requests : requests.reverse()
      ).map(([image, options]) =>
        textureManager.getTextureForImageData(image, options)
      );
      expect(sameTexture).toBe(texture);
      texture.writeImageData.mockClear();
      setScalars(imageData, new Float32Array([0, 2]));
      expect(
        textureManager.getTextureForImageData(imageData, {
          owner,
          updatedExtents,
        })
      ).not.toBe(texture);
      expect(texture.writeImageData).not.toHaveBeenCalled();
      expect(texture.writeSubImageData).not.toHaveBeenCalled();
    }
  );

  it('patches the texture that a caller without an owner gives', () => {
    const { device, textureManager } = createDevice([]);
    const earlierImage = createImageData(new Float32Array([0, 1]));

    const texture = textureManager.getTextureForImageData(earlierImage);
    expect(
      textureManager.getTextureForImageData(
        createImageData(new Float32Array([0, 2])),
        { existingTexture: texture, updatedExtents }
      )
    ).toBe(texture);
    expect(texture.writeSubImageData).toHaveBeenCalledOnce();
    expect(device.created).toHaveLength(1);

    // The texture does not hold the earlier image any more.
    expect(textureManager.getTextureForImageData(earlierImage)).not.toBe(
      texture
    );
  });

  it('keeps one float32 texture when the next images fit half float', () => {
    const { textureManager } = createDevice(['float32-filterable']);
    const owner = {};
    const show = (values) =>
      textureManager.getTextureForImageData(
        createImageData(Int16Array.from(values)),
        { owner, updatedExtents }
      );

    const texture = show([0, 3000]);
    expect(texture.getFormat()).toBe('r32float');
    expect(show([0, 1])).toBe(texture);
    // An image of another size needs another texture anyway.
    expect(show([0, 1, 2]).getFormat()).toBe('r16float');
  });

  it.each([
    ['unchanged', () => {}],
    ['changed', (scalars) => scalars.modified()],
  ])(
    'writes other values into the texture of the owner and forgets the %s earlier array',
    (name, changeScalars) => {
      const { device, textureManager } = createDevice([]);
      const earlierImage = createImageData(new Float32Array([0, 1]));
      const owner = {};

      const texture = textureManager.getTextureForImageData(earlierImage, {
        owner,
      });
      expect(
        textureManager.getTextureForImageData(
          createImageData(new Float32Array([2, 3])),
          { owner, updatedExtents }
        )
      ).toBe(texture);
      expect(texture.writeImageData).toHaveBeenCalledOnce();
      expect(device.created).toHaveLength(1);

      changeScalars(earlierImage.getPointData().getScalars());
      expect(
        textureManager.getTextureForImageData(earlierImage, { owner: {} })
      ).not.toBe(texture);
      expect(texture.writeImageData).toHaveBeenCalledOnce();
    }
  );

  it('hands over the texture of an image when its owner shows another one', () => {
    const { textureManager } = createDevice([]);
    const imageData = createImageData(new Float32Array([0, 1]));
    const owner = {};

    const texture = textureManager.getTextureForImageData(imageData, { owner });
    textureManager.getTextureForImageData(
      createImageData(new Float32Array([2, 3])),
      { owner }
    );
    expect(
      textureManager.getTextureForImageData(imageData, { owner: {} })
    ).toBe(texture);
    expect(texture.writeImageData).not.toHaveBeenCalled();
  });

  it.each([
    ['another owner', { owner: {} }],
    ['a caller without an owner', {}],
  ])(
    'does not write other values into a texture that %s uses',
    (name, options) => {
      const { textureManager } = createDevice([]);
      const imageData = createImageData(new Float32Array([0, 1]));
      const owner = {};

      const texture = textureManager.getTextureForImageData(imageData, {
        owner,
      });
      textureManager.getTextureForImageData(imageData, options);
      expect(
        textureManager.getTextureForImageData(
          createImageData(new Float32Array([2, 3])),
          { owner, updatedExtents }
        )
      ).not.toBe(texture);
      expect(texture.writeImageData).not.toHaveBeenCalled();
      expect(texture.writeSubImageData).not.toHaveBeenCalled();
    }
  );

  it.each(['earlier', 'new'])(
    'keeps a shared texture as it is when the %s of two data arrays gets other values',
    (changed) => {
      const { textureManager } = createDevice([]);
      const values = new Float32Array([0, 1]);
      const images = {
        earlier: createImageData(values),
        new: createImageData(values),
      };
      const owners = { earlier: {}, new: {} };
      const request = (name, options) =>
        textureManager.getTextureForImageData(images[name], {
          owner: owners[name],
          ...options,
        });

      // Both owners use the earlier array until one of them gets the new one.
      const texture = request('earlier');
      textureManager.getTextureForImageData(images.earlier, {
        owner: owners.new,
      });
      expect(request('new', { updatedExtents })).toBe(texture);

      const scalars = images[changed].getPointData().getScalars();
      scalars.setData(new Float32Array([2, 3]), 1);
      expect(request(changed)).not.toBe(texture);
      expect(texture.writeImageData).not.toHaveBeenCalled();
    }
  );
});

describe('vtkWebGPUTextureManager 16 bit formats on tier1 devices', () => {
  it.each([false, true])(
    'selects compact and accurate formats with float32 filtering %s',
    (float32Filterable) => {
      const features = ['texture-formats-tier1'];
      if (float32Filterable) features.push('float32-filterable');
      const { textureManager } = createDevice(features);
      for (const values of [
        new Int16Array([-30000, 30000]),
        new Uint16Array([0, 60000]),
      ]) {
        const image = createImageData(values);
        const accurate = textureManager.getTextureForImageData(image);
        const compact = textureManager.getTextureForImageData(image, {
          preferSizeOverAccuracy: true,
        });

        expect(accurate.getFormat()).toBe(
          float32Filterable ? 'r32float' : 'r16float'
        );
        expect(compact.getFormat()).toBe('r16float');
      }
    }
  );
});
