// Watches the modified events of a set of objects, so that a view node can
// tell that nothing it depends on changed without reading modified times.
//
// The callbacks reference only the small state of the watcher, never the
// view node that owns it, so a watched object does not keep a view node or
// its GPU resources alive.

const stats = { slowPaths: 0 };
let verifying = false;

// Counts a view node that rebuilt its state instead of reusing it.
export function countSlowPath() {
  stats.slowPaths++;
}

export function getSlowPathCount() {
  return stats.slowPaths;
}

// When on, the view nodes also read every modified time that the watchers
// replace and throw when one changed without a modified event.
export function setVerifyChanges(on) {
  verifying = !!on;
}

export function isVerifyingChanges() {
  return verifying;
}

export function throwMissedChange(what) {
  throw new Error(`${what} changed without a modified event`);
}

// A counter that several watchers increase together, so that the view
// nodes of one actor learn from one number that any of them saw a change.
export function newChangeCounter() {
  return { version: 0 };
}

export function newChangeWatcher() {
  const state = { version: 0, subscriptions: new Map(), counter: null };
  const onModified = () => {
    state.version++;
    if (state.counter) {
      state.counter.version++;
    }
  };

  // Watches exactly the given objects, ignoring null entries. Objects that
  // stay watched keep their subscription: a modified callback slot is never
  // reused once released.
  function watch(objects) {
    const subscriptions = state.subscriptions;
    const wanted = new Set();
    for (let i = 0; i < objects.length; i++) {
      if (objects[i]) {
        wanted.add(objects[i]);
      }
    }
    subscriptions.forEach((subscription, object) => {
      if (!wanted.has(object)) {
        subscription?.unsubscribe();
        subscriptions.delete(object);
      }
    });
    wanted.forEach((object) => {
      if (!subscriptions.has(object)) {
        subscriptions.set(object, object.onModified?.(onModified));
      }
    });
  }

  function release() {
    state.subscriptions.forEach((subscription) => subscription?.unsubscribe());
    state.subscriptions.clear();
    onModified();
  }

  // Also counts the changes on the given counter, or on none when null.
  function setCounter(counter) {
    state.counter = counter;
  }

  return {
    getVersion: () => state.version,
    // Counts a change that no modified event signals.
    signal: onModified,
    setCounter,
    watch,
    release,
  };
}

// The objects whose modified times make up the modified time of a data set:
// the data set, its points and cell arrays, its attribute containers and
// their arrays.
export function collectDataSetObjects(dataSet, objects) {
  if (!dataSet) {
    return objects;
  }
  objects.push(
    dataSet,
    dataSet.getPoints?.(),
    dataSet.getVerts?.(),
    dataSet.getLines?.(),
    dataSet.getPolys?.(),
    dataSet.getStrips?.()
  );
  const containers = [
    dataSet.getPointData?.(),
    dataSet.getCellData?.(),
    dataSet.getFieldData?.(),
  ];
  for (let i = 0; i < containers.length; i++) {
    const container = containers[i];
    if (container) {
      objects.push(container, ...container.getArrays());
    }
  }
  return objects;
}

export default {
  collectDataSetObjects,
  countSlowPath,
  getSlowPathCount,
  isVerifyingChanges,
  newChangeCounter,
  newChangeWatcher,
  setVerifyChanges,
  throwMissedChange,
};
