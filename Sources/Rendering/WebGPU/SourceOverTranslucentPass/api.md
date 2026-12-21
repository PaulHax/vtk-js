# WebGPU source-over translucency

Install this pass on a native WebGPU view when the application supplies
a back-to-front order and needs ordinary alpha compositing.

```js
import vtkWebGPUForwardPass from 'vtk.js/Sources/Rendering/WebGPU/ForwardPass';
import vtkWebGPUSourceOverTranslucentPass from 'vtk.js/Sources/Rendering/WebGPU/SourceOverTranslucentPass';

view.setRenderPasses([
  vtkWebGPUForwardPass.newInstance({
    translucentPass: vtkWebGPUSourceOverTranslucentPass.newInstance(),
  }),
]);
```

The pass applies to the whole translucent stage of each renderer. It uses
renderer traversal order between actors and each mapper's submitted order
within an actor. Set the Gaussian mapper's Uint32 `pointOrder` to choose the
visible subset and its back-to-front order. The pass tests opaque depth with
depth writes disabled and supports the render window's 1× and 4× samples.

For interleaved depth across translucent actors, combine their ordered
geometry in one mapper or use the default weighted order-independent pass.
Materials that sample the opaque color buffer for refraction require the
default pass.
