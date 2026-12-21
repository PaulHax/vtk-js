import { expect, it } from 'vitest';
import testUtils from 'vtk.js/Sources/Testing/testUtils';
import { createTrackedRenderView } from 'vtk.js/Sources/Testing/renderTestUtils';
import vtkOpenGLHardwareSelector from 'vtk.js/Sources/Rendering/OpenGL/HardwareSelector';
import { FieldAssociations } from 'vtk.js/Sources/Common/DataModel/DataSet/Constants';

const { ID_HIGH24 } = vtkOpenGLHardwareSelector.PassTypes;

// Every prop of a selection reports its maximum, in the order of drawing
it.skipIf(__VTK_TEST_NO_WEBGL__).each([
  ['FIELD_ASSOCIATION_CELLS', 'setMaximumCellId'],
  ['FIELD_ASSOCIATION_POINTS', 'setMaximumPointId'],
])(
  'draws the high bits of ids if any prop has them, %s',
  (field, setMaximum) => {
    const gc = testUtils.createGarbageCollector();
    const { renderer, view } = createTrackedRenderView(gc);
    const selector = view.getSelector();
    selector.setFieldAssociation(FieldAssociations[field]);
    selector.attach(view, renderer);

    selector.beginSelection();
    selector[setMaximum](0x1000000);
    selector[setMaximum](10);
    expect(selector.passRequired(ID_HIGH24)).toBe(true);
    selector.endSelection();

    selector.beginSelection();
    selector[setMaximum](10);
    expect(selector.passRequired(ID_HIGH24)).toBe(false);
    selector.endSelection();
    gc.releaseResources();
  }
);
