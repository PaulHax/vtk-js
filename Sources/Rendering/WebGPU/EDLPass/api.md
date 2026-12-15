## Eye-dome lighting

Shade depth edges on opaque surfaces without normals or lights. Register
the pass after opaque geometry so splats blend over the result.

```js
import EDL from '@kitware/vtk.js/Rendering/WebGPU/EDLPass';
import Forward from '@kitware/vtk.js/Rendering/WebGPU/ForwardPass';

const lighting = EDL.newInstance({ radius: 2, strength: 0.8 });
const forward = Forward.newInstance();
forward.setPostOpaquePasses(renderer, [lighting]);
view.setRenderPasses([forward]);
```

## Controls

- `strength` adjusts contrast. Use 0 to bypass shading. Default 1.
- `radius` sets the distance in canvas pixels. The default is 1 and the
  footprint never shrinks below one rendered pixel.
- `neighbourCount` selects four axial samples or eight including diagonals
  (the default).

EDL preserves alpha and ignores the background. With multisampling enabled,
it logs an error and leaves the image unchanged.

## Shading

Only closer neighbours contribute. Let `z` and `s` be the center and
neighbour depths in view space and `d` their separation in canvas pixels.
Sum `log(z / s) / d` for perspective views or
`(z - s) / (viewHeight * d)` for parallel views.

Scale RGB by `exp(-100 * strength * sum)`. The coefficient matches
`vtkEDLShadeFS.glsl` (5 times 20).
