import { afterAll, beforeAll, it, vi } from 'vitest';
import macro from 'vtk.js/Sources/macros';
import { allowLogs } from 'vtk.js/Sources/Testing/logging';

const { vtkErrorMacro, vtkWarningMacro } = macro;

// The messages below are not worth showing in the test output.
beforeAll(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(() => vi.restoreAllMocks());

it('passes when a test logs only the messages it allows', () => {
  allowLogs('error', /No input/, 2);
  allowLogs('warn', /deprecated/);
  vtkErrorMacro('No input!');
  console.error('No input!');
  vtkWarningMacro('setFoo() is deprecated');
});

it.fails('fails on a warning that is not allowed', () => {
  vtkWarningMacro('setFoo() is deprecated');
});

it.fails('fails on a direct console.error', () => {
  console.error('No input!');
});

it.fails('fails on another message of the allowed level', () => {
  allowLogs('error', /No input/);
  vtkErrorMacro('Error compiling shader');
});

it.fails('fails when a message appears more often than allowed', () => {
  allowLogs('error', /No input/);
  vtkErrorMacro('No input!');
  vtkErrorMacro('No input!');
});
