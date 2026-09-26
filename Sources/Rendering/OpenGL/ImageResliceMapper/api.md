## Introduction

This class is not intended for general use. Please use the ImageResliceMapper under Rendering/Core.
This class is a WebGL implementation of that generic renderable class. This class will automatically
be instantiated and rendered as needed by the OpenGL RenderWindow.

## Methods

### releaseGraphicsResources(openGLRenderWindow)

Release GPU resources, retaining the scalar and lookup textures used by other
mappers. The window defaults to the last render window. Resources are recreated
on the next render.
