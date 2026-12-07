WebGPU point sprite mapper

vtkWebGPUPointSpriteMapper renders a vtkPointSpriteMapper with a `WebGPU`
view. It extends the simple points of vtkWebGPUPointGaussianMapper: it scales
the point size by `pointSizeScale`, discards the corners of round points when
`circle` is set, and sizes points in model units with `worldSize`, using the
active viewport and projection, including explicit projection matrices. The
scaled actor point size is the smallest drawn diameter. Opaque points write
depth. Every draw, of points or splats, is limited to `maximumPointCount`: a
negative count draws every point and zero draws none.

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
neighbouring pixel compared with the quad path, and a sprite smaller than one
pixel always lights exactly one pixel.

Import the WebGPU Geometry or All rendering profile to register it.
