import { it, expect } from 'vitest';
import vtkImplicitBoolean from 'vtk.js/Sources/Common/DataModel/ImplicitBoolean';
import vtkSphere from 'vtk.js/Sources/Common/DataModel/Sphere';
import vtkTransform from 'vtk.js/Sources/Common/Transform/Transform';

const { Operation } = vtkImplicitBoolean;

it.each([
  ['UNION', -1],
  ['INTERSECTION', 0],
  ['DIFFERENCE', 1],
])(
  'vtkImplicitBoolean %s applies the transform of its operands',
  (operation, expected) => {
    // The point is on the surface of the first sphere (value 0) and, through
    // the transform, at the center of the second one (value -1).
    const point = [2, 0, 0];
    const fixed = vtkSphere.newInstance({ radius: 1, center: [1, 0, 0] });
    const moved = vtkSphere.newInstance({ radius: 1, center: [0, 0, 0] });
    const transform = vtkTransform.newInstance();
    transform.translate(-2, 0, 0);
    moved.setTransform(transform);

    const implicitBoolean = vtkImplicitBoolean.newInstance({
      operation: Operation[operation],
      functions: [fixed, moved],
    });

    expect(implicitBoolean.evaluateFunction(point)).toBe(expected);
  }
);

it('vtkImplicitBoolean subtracts an object that only has evaluateFunction', () => {
  const halfSpace = {
    offset: 5,
    evaluateFunction([x]) {
      return x - this.offset;
    },
  };
  const implicitBoolean = vtkImplicitBoolean.newInstance({
    operation: Operation.DIFFERENCE,
    functions: [vtkSphere.newInstance({ radius: 1 }), halfSpace],
  });
  expect(implicitBoolean.evaluateFunction([1, 0, 0])).toBe(4);
});
