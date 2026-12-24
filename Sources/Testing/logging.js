import { aroundEach } from 'vitest';
import macro from 'vtk.js/Sources/macros';

const levels = ['warn', 'error'];
let allowances;

aroundEach(async (runTest) => {
  const original = {};
  let unexpected;
  allowances = [];

  levels.forEach((level) => {
    original[level] = console[level];
    const log = (...args) => {
      const message = args.map(String).join(' ');
      const allowance = allowances.find(
        (item) =>
          item.level === level && item.count > 0 && item.pattern.test(message)
      );
      if (allowance) {
        allowance.count -= 1;
        return;
      }
      // vitest.config.mjs matches the start of this text to skip the CI retry.
      unexpected ??= new Error(
        `Unexpected console.${level}: ${message}\n\n` +
          `If the test causes this on purpose, call allowLogs('${level}', /part of the message/) ` +
          `from vtk.js/Sources/Testing/logging first. Otherwise fix the cause.`
      );
      original[level](...args);
    };
    console[level] = log;
    macro.setLoggerFunction(level, log);
  });

  try {
    await runTest();
  } finally {
    levels.forEach((level) => {
      console[level] = original[level];
      macro.setLoggerFunction(level, original[level]);
    });
  }

  if (unexpected) throw unexpected;
}, 0); // The test body retains its configured timeout.

/**
 * Let the current test log a message that it causes on purpose. Any other
 * warning or error, and any message beyond `count`, still fails the test.
 *
 * @param {'warn'|'error'} level
 * @param {RegExp} pattern matches the text of the message
 * @param {number} [count] how many times the message may appear
 */
export function allowLogs(level, pattern, count = 1) {
  allowances.push({ level, pattern, count });
}
