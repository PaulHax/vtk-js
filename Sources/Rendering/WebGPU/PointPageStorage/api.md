## Introduction

vtkWebGPUPointPageStorage holds point sprite tuples in fixed-size pages of one
WebGPU storage buffer, so an application can stream and replace the points of
many tiles without repacking the rest, and draw them with one actor. Hand it
to a `vtkPointSpriteMapper` with `setPreparedPointPages` in a `WebGPU` view
(see the [WebGPU point sprite mapper](../PointSpriteMapper/api.md)). It has
the same contract as the [Gaussian page storage](../GaussianPageStorage/api.md),
with 16-byte tuples.

```js
import vtkWebGPUPointPageStorage, {
  packPointTuples,
} from '@kitware/vtk.js/Rendering/WebGPU/PointPageStorage';

const storage = vtkWebGPUPointPageStorage.newInstance({
  pageTupleCount: 65536,
  pageCount: 64,
});
storage.attachDevice(view.getDevice());
const page = storage.allocatePage();
storage.setPageOrigin(page, tileOrigin);
storage.writeTuples(
  page,
  0,
  packPointTuples({ count, positions, colors: rgb, colorComponents: 3 })
);
spriteMapper.setPreparedPointPages({
  storage,
  ranges: Uint32Array.of(page, 0, count),
  rangeAttributes: Float32Array.of(pointSize, 0, 1),
});
```

## Layout and offsets

A tuple is four 32-bit words (16 bytes): the page-local position as three
float32 values, then the colour as RGBA8 in one word with red in the lowest
byte. Tuple `t` of page `p` lives at slot `p * pageTupleCount + t`, byte
offset `slot * 16`. `writeTuples` takes a `Uint32Array` or `Float32Array` of
whole tuples inside one allocated page and returns the bytes it queued, which
is the only tuple upload the storage performs. `packPointTuples` packs flat
positions and byte colours, RGB or RGBA, into that layout. The sprite mapper
draws page points opaque and ignores the alpha byte.

## Ownership and release

The caller owns allocation, byte accounting and the schedule of writes.
`allocatePage` hands out the lowest free page and `releasePage` returns it; a
released page keeps its bytes until it is rewritten, and a render whose
ranges still reference it is rejected, so republish the ranges first. Mappers
bind the buffer but never write or destroy it. Several mappers in views on
the same device can draw from one storage.

## Camera-relative placement

Each page has a double-precision model origin. Every frame the mapper maps
the origins through the actor matrix, subtracts the renderer's stabilized
center, and uploads the 16-byte page translations only when they change.
Moving the eye, recentering, or moving a tile's origin never rewrites tuples.

## Growth and device generations

`grow` adds pages at the end and copies the existing pages into a larger
buffer on the GPU, so slots, origins and contents stay valid. `attachDevice`
creates the buffer on a device; each new buffer starts a generation with
zeroed pages while allocations and origins carry over. A mapper attaches its
own device before drawing, so after device replacement or
`releaseGraphicsResources` the generation changes and the caller rewrites its
resident pages. The buffer lives on one device at a time.
