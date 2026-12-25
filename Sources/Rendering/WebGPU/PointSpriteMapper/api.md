WebGPU point sprite mapper

vtkWebGPUPointSpriteMapper renders a vtkPointSpriteMapper with a `WebGPU`
view. It extends the simple points of vtkWebGPUPointGaussianMapper: it scales
the point size by `pointSizeScale`, discards the corners of round points when
`circle` is set, and sizes points in model units with `worldSize`, using the
active viewport and projection, including explicit projection matrices. The
scaled actor point size is the smallest drawn diameter. A point with a size
above zero is at least one rendered pixel wide, so distant points stay
visible, also when the forward pass renders a reduced image. Without
multisampling, a round point below 1.5 rendered pixels is drawn as a square,
because its disc can miss every pixel center. Opaque points write depth. Every
draw, of points or splats, is limited to `maximumPointCount`: a negative count
draws every point and zero draws none.

Opaque sprites skip blending and fragment discards. A sprite draw is opaque
when it is in the opaque pass, is not emissive, uses the compact sprite
layout (`scaleFactor` zero, three-component points, no opacity array and no
`directColorArray`), every mapped color, if any, has alpha 255 and the actor
opacity is one. When such a draw also has square points (`circle` off), no
`worldSize`, and a scaled point size of at most one pixel, each sprite is
drawn as a single WebGPU point primitive instead of a quad. A point
primitive covers the one pixel that contains its projected center, while the
quad covers the pixels whose centers fall inside it. So a single-pixel
square point whose center lies on or near a pixel boundary can land on the
neighbouring pixel compared with the quad path.

Import the WebGPU Geometry or All rendering profile to register it.

## Point pages

`setPreparedPointPages` draws points from caller-written
[point page storage](../PointPageStorage/api.md) instead of the input data:
16 bytes per point, one actor for many tiles, one instanced draw per range.
Ranges that continue one another in the storage are drawn together.

```js
mapper.setPreparedPointPages({
  storage, // vtkWebGPUPointPageStorage
  ranges: Uint32Array.of(pageA, 0, countA, pageB, 0, countB),
  // [pointSize, worldSize, fade] per range
  rangeAttributes: Float32Array.of(2, 0, 1, 3, 0.25, 1),
});
```

Each row of `rangeAttributes` gives its range a point size in pixels, which
replaces the actor point size, and a world size in model units, which
replaces the mapper `worldSize` (0 sizes the range in pixels, and otherwise
the point size is the floor). `pointSizeScale`, `circle`, `maximumPointCount`
and the actor opacity keep their meaning for the whole mapper. To draw a
prefix of a tile, shorten the count of its range. Without `rangeAttributes`,
every range uses the actor point size and the mapper `worldSize`.

The fade, in [-1, 1], is the fraction of a range's pixels that are drawn, for
cross-fading octree nodes without sorting. A fade of 0 skips the range without
a draw, and 1 or -1 draws all of it. In between, the points still draw opaque
in the opaque pass and write depth, and a screen-door discard against a 4x4
ordered-dither threshold anchored to the framebuffer pixel removes the rest:
a fade `f` in (0, 1) keeps the pixels whose threshold is below `f`, and a fade
in (-1, 0) keeps those whose threshold is at least `1 + f`. Ranges at `f` and
`f - 1` therefore cover complementary pixels: fade children in at `f` and
their parent out at `f - 1` and the pair neither leaves holes nor overlaps.
The fade has 16 levels.

The shader finds a point's row through its page, so the mapper keeps one
16-byte row per storage page and uploads them only when the caller replaces
`ranges` or `rangeAttributes` with different rows. Ranges that share a page
must therefore share their row, which holds when each tile has pages of its
own; choose `pageTupleCount` near the typical tile size to limit the unused
tail of each tile's last page. Camera moves, recentring and new ranges upload
no tuples, only the 16-byte page translations when they change.

By default page points are opaque: their alpha byte is ignored, the mapper
reports itself opaque, and with an actor opacity of 1 the points draw in the
opaque pass without blending and write depth. The pipeline is chosen per
mapper:

- When every drawn range has a fade of 1 or -1, square points draw without a
  fragment `discard`, so they keep early depth rejection. Round points
  (`circle`) discard their corners, and a drawn range with a fade strictly
  between -1 and 1 switches the mapper to a pipeline with the dither discard.
- When no drawn range has a world size and every drawn range's point size
  times `pointSizeScale` is at most 1, and `circle` is off, points rasterize
  as a point list, one vertex per point.

Several mappers can bind the same storage in one view, for example one for
the one-pixel tiles, which then get the point list, and one for the rest.
`order` and `gpuSort` are not available with point pages, and they need a
`scaleFactor` of 0.

## Translucent point pages

`alphaMode: 'blend'` makes the alpha byte of each tuple, written by
`packPointTuples` from RGBA colours, the point's opacity:

```js
mapper.setPreparedPointPages({
  storage,
  ranges,
  rangeAttributes,
  alphaMode: 'blend', // default 'opaque'
});
```

The mapper then reports itself translucent, so the actor draws in the
renderer's translucent pass, never in the opaque pass. A point's alpha is
its byte over 255 times the actor opacity. A point of alpha 0 draws no
fragment. No translucent pass writes depth, so blended points never hide
anything drawn after them, while opaque geometry in front of them hides them.
Points are drawn in the order of `ranges`, then of their slots, and are not
sorted:

- Under the default order-independent pass, overlapping points blend
  without regard to order through weighted averaging, so the image does not
  depend on the order. A single point of alpha `a` over a background gives
  `a * colour + (1 - a) * background`, as alpha blending does; where points
  overlap, the result approximates their composite, weighted towards nearer
  points.
- Under `vtkWebGPUSourceOverTranslucentPass`, each point is blended over
  what is already drawn, in draw order. Where translucent points overlap,
  a point drawn later appears in front even when it is farther away. Order
  the ranges back to front, as far as tiles allow, to limit these errors.

The other options keep their meaning:

- `rangeAttributes`: sizes are unchanged, and a fade strictly between -1 and
  1 still removes pixels by the ordered dither, now in the translucent pass.
- `rangeOpacities`, one value in [0, 1] per range as for Gaussian pages,
  multiplies the alpha of each range's points; ranges that share a page need
  the same value, and a range at 0 draws nothing. Without `alphaMode:
  'blend'` point pages reject it.
- `circle` discards the corners of round points; square points blend their
  whole square. Blended points always draw as quads, never as a point list.
- Point pages draw nothing for the hardware selector, opaque or blended, so
  they cannot be picked.

`alphaMode` stands in for what VTK derives from the alpha range of RGBA
scalars (`vtkScalarsToColors::IsOpaque`), which cannot be read from tuples
that live only on the GPU. The pass is chosen with VTK's precedence:

1. The actor's `forceOpaque`, then `forceTranslucent`, win over the mapper,
   as in `vtkActor::HasOpaqueGeometry`. With `forceOpaque`, blended pages
   draw in the opaque pass, blend over what that pass has drawn before them
   and write depth, except at alpha 0. With `forceTranslucent`, opaque pages
   draw in the translucent pass at the actor opacity, their alpha byte still
   ignored, as the `'opaque'` mode declares. An emissive mapper on a
   `forceTranslucent` actor blends as any translucent draw, not additively.
2. `emissive` wins over `alphaMode`, as in
   `vtkOpenGLPointGaussianMapper::HasTranslucentPolygonalGeometry`: the
   mapper reports itself opaque and the points add their colour, weighted by
   their alpha, after the other opaque geometry, testing its depth without
   writing depth.
3. Otherwise `alphaMode: 'blend'` makes the mapper translucent.

A mapper draws all its pages in one mode, because an actor draws in either
the opaque or the translucent pass. For tiles of both kinds, use two
mappers, each with its own actor, binding the same storage: one with the
opaque pages, which keep the opaque pass, its fast paths and depth writes,
and one with `alphaMode: 'blend'` and the translucent pages.
