WebGPU point sprite mapper

vtkWebGPUPointSpriteMapper renders a vtkPointSpriteMapper with a `WebGPU`
view. It extends the simple points of vtkWebGPUPointGaussianMapper: it scales
the point size by `pointSizeScale`, discards the corners of round points when
`circle` is set, and sizes points in model units with `worldSize`, using the
active viewport and projection, including explicit projection matrices. The
scaled actor point size is the smallest drawn diameter. Opaque points write
depth. Every draw, of points or splats, is limited to `maximumPointCount`: a
negative count draws every point and zero draws none.

Import the WebGPU Geometry or All rendering profile to register it.
