---
title: Creating a test in VTK.js
---

# Creating a test in VTK.js

VTK.js tests use [Vitest](https://vitest.dev/) in browser mode through Playwright. Test files are picked up from `Sources/**/test*.js`.

Class tests usually live in a `test` directory next to the class. Shared repository tests live in `Sources/Testing/test*.js`.

## Writing tests

Use Vitest APIs directly:

```js
import { it, expect } from "vitest";

it("validates defaults", () => {
  const instance = vtkMyClass.newInstance();
  expect(instance.getProp1()).toBe("prop1 default value");
});
```

For rendering tests:

- Use `it.skipIf(__VTK_TEST_NO_WEBGL__)` for WebGL-specific tests.
- Use `it.skipIf(!__VTK_TEST_WEBGPU__)` for WebGPU-specific tests.
- Use `testUtils.createGarbageCollector()` to clean up VTK objects and DOM nodes.
- Use `testUtils.compareImages(image, [baseline], testName, tolerance)` for baseline image checks.

## Expected warnings and errors

A test fails when it logs a warning or an error, through `vtkWarningMacro` and `vtkErrorMacro` or directly through `console`. If the test causes the message on purpose, allow it before the call that logs it:

```js
import { it, expect } from "vitest";
import { allowLogs } from "vtk.js/Sources/Testing/logging";

it("rejects a negative size", () => {
  const instance = vtkMyClass.newInstance();
  allowLogs("error", /size must be positive/);
  expect(instance.setSize(-1)).toBe(false);
});
```

The pattern names the message. A third argument allows it more than once: `allowLogs("error", /size must be positive/, 2)`. Any other warning or error still fails the test, and the allowance ends with the test.

Allow only messages that the test is about. When a message points to a deprecated call or to a wrong setup, fix the test instead.

## Running tests

```sh
$ npm test
$ npm run test:watch
$ npm run test:firefox
$ npm run test:webgpu
$ npx vitest run Sources/Common/Core/DataArray/test/testDataArray.js
```

The default local browser is Chromium. `test:firefox` selects Firefox, and `test:webgpu` enables the WebGPU test path.

For a local headless run:

```sh
$ npx vitest run --browser.headless
```

For the Vitest UI:

```sh
$ npx vitest --ui
```

## Baseline images

Image comparison tests use checked-in PNG baselines next to the test file. To update a baseline, run the test locally, save the image produced by `captureNextImage()`, replace the baseline PNG, and re-run the test.
