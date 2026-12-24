import { it, expect } from 'vitest';
import macro from 'vtk.js/Sources/macros';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import vtkGeometryRepresentationProxy from 'vtk.js/Sources/Proxy/Representations/GeometryRepresentationProxy';
import vtkPolyData from 'vtk.js/Sources/Common/DataModel/PolyData';
import vtkProxyManager from 'vtk.js/Sources/Proxy/Core/ProxyManager';
import vtkSourceProxy from 'vtk.js/Sources/Proxy/Core/SourceProxy';
import vtkViewProxy from 'vtk.js/Sources/Proxy/Core/ViewProxy';

// ----------------------------------------------------------------------------
// vtkTestProxyClass methods
// ----------------------------------------------------------------------------
function testProxyClass(publicAPI, model) {
  // Set our className
  model.classHierarchy.push('vtkTestProxyClass');
}

// ----------------------------------------------------------------------------
// Object factory
// ----------------------------------------------------------------------------
const DEFAULT_VALUES = {};

// ----------------------------------------------------------------------------
function extend(publicAPI, model, initialValues = {}) {
  Object.assign(model, DEFAULT_VALUES, initialValues);

  // Object methods
  macro.obj(publicAPI, model);

  // Proxy methods
  macro.proxy(publicAPI, model);

  testProxyClass(publicAPI, model);
}

const vtkTestProxyClass = {
  newInstance: macro.newInstance(extend, 'vtkTestProxyClass'),
};

// ----------------------------------------------------------------------------

const defaultConfig = {
  definitions: {
    Sources: {
      TrivialProducer: {
        class: vtkTestProxyClass,
        options: {
          activateOnCreate: true,
        },
      },
    },
  },
};

function newProxyManager(proxyConfiguration = defaultConfig) {
  return vtkProxyManager.newInstance({ proxyConfiguration });
}

// ----------------------------------------------------------------------------
// Tests
// ----------------------------------------------------------------------------

it('Proxy activation via config', () => {
  const proxyManager = newProxyManager();
  expect(proxyManager.getActiveSource(), 'No initial active source').toBe(
    undefined
  );

  const proxy = proxyManager.createProxy('Sources', 'TrivialProducer');
  expect(
    proxyManager.getActiveSource(),
    'Active source set after proxy creation'
  ).toBe(proxy);

  proxyManager.onModified(() => {
    expect.fail(
      'Proxy manager should not be modified when activating proxy twice'
    );
  });
  proxy.activate();

  proxy.getState();
});

it('Proxy activation via .activate()', () => {
  const proxyManager = newProxyManager();
  expect(
    proxyManager.getActiveSource(),
    'Proxy manager should not be modified when activating proxy twice'
  ).toBe(undefined);

  const proxy = proxyManager.createProxy('Sources', 'TrivialProducer', {
    // Inhibit the default { activateOnCreate: true }
    activateOnCreate: false,
  });
  expect(proxyManager.getActiveSource(), 'No initial active source').toBe(
    undefined
  );

  proxyManager.onModified(() => {});

  proxy.activate();
  expect(
    proxyManager.getActiveSource(),
    'No active source after proxy creation'
  ).toBe(proxy);
});

it('Proxies serialize as null, also in the state of their view', () => {
  const gc = testUtils.createGarbageCollector();
  const proxyManager = newProxyManager({
    definitions: {
      Sources: { PolyData: { class: vtkSourceProxy } },
      Representations: { Geometry: { class: vtkGeometryRepresentationProxy } },
      Views: { View3D: { class: vtkViewProxy } },
    },
    representations: { View3D: { vtkPolyData: { name: 'Geometry' } } },
  });
  const source = proxyManager.createProxy('Sources', 'PolyData');
  source.setInputData(vtkPolyData.newInstance());
  const view = gc.registerResource(proxyManager.create3DView());
  const representation = proxyManager.getRepresentation(source, view);

  [proxyManager, source, view, representation].forEach((proxy) => {
    expect(JSON.stringify(proxy), proxy.getClassName()).toBe('null');
  });
  // The representation proxy is a view prop of the renderer.
  const rendererState = JSON.parse(JSON.stringify(view.getRenderer()));
  expect(rendererState.props).toEqual([null]);
});
