## Introduction

vtkWebGPUGaussianPageStorage holds Gaussian splat tuples in fixed-size pages of
one WebGPU storage buffer, so an application can stream, replace and order
splats from many tiles without repacking the rest. Hand it to a
`vtkPointGaussianMapper` with `setPreparedPointPages` in a `WebGPU` view.

```js
import vtkWebGPUGaussianPageStorage, {
  packGaussianTuples,
} from '@kitware/vtk.js/Rendering/WebGPU/GaussianPageStorage';

const storage = vtkWebGPUGaussianPageStorage.newInstance({
  pageTupleCount: 4096,
  pageCount: 256,
});
storage.attachDevice(view.getDevice());
const page = storage.allocatePage();
storage.setPageOrigin(page, tileOrigin);
storage.writeTuples(
  page,
  0,
  packGaussianTuples({ count, positions, scales, rotations, colors, opacities })
);
mapper.setPreparedPointPages({
  storage,
  ranges: Uint32Array.of(page, 0, count),
});
```

## Layout and offsets

A tuple is 16 floats (64 bytes): page-local position and opacity, scale and
one unused float, rotation quaternion as w, x, y, z, and linear RGBA colour
whose alpha is unused. Tuple `t` of page `p` lives at slot
`p * pageTupleCount + t`, byte offset `slot * 64`. `writeTuples` writes whole
tuples inside one allocated page and returns the bytes it queued, which is
the only tuple upload the storage performs.

## Ownership and release

The caller owns allocation, byte accounting, sorting and the schedule of
writes. `allocatePage` hands out the lowest free page and `releasePage`
returns it; a released page keeps its bytes until it is rewritten, and a
render that still references it through ranges or an order is rejected, so
republish those first. The mapper binds the buffer but never writes or
destroys it.

## Growing

`grow(pageCount)` adds pages at the end and returns true, or returns false
when the storage already has that many pages. It throws when asked to shrink
or when the buffer would exceed the device's buffer limits. Existing pages
keep their numbers, allocations, origins and contents, so ranges and orders
over them stay valid and the generation does not change. With a device
attached, the GPU copies the old buffer into a new, larger one and nothing
is uploaded from the CPU; until that copy finishes, both buffers exist.
`getBuffer()` then returns the new buffer, and mappers bind it on their next
render. A GPU-sorted mapper sorts again because the contents revision
changes. Without a device, only the page count grows and the next
`attachDevice` creates a buffer of the new size.

## Camera-relative placement

Each page has a double-precision model origin. Every frame the mapper maps
the origins through the actor matrix, subtracts the renderer's stabilized
center, and uploads the 16-byte page translations only when they change.
Moving the eye, recentering, or moving a tile's origin never rewrites tuples.

## Draws

`ranges` draws flat `[page, firstTuple, count]` triples as instance ranges
and costs no upload. `order` is a one-component Uint32 `vtkDataArray` of
slots in draw order, for example a back-to-front sort across tiles with the
[source-over pass](../SourceOverTranslucentPass/api.md); changing it uploads
only the order.

## Device generations

`attachDevice` creates the buffer on a device; each new buffer starts a
generation with zeroed pages while allocations and origins carry over. A
mapper attaches its own device before drawing, so after device replacement
or `releaseGraphicsResources` the generation changes and the caller rewrites
its resident pages. The buffer lives on one device at a time, so mappers in
views on different devices need separate storages.
