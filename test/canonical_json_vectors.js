// test/canonical_json_vectors.js
//
// Shared canonical JSON test vectors.
//
// This file has ZERO dependencies: no require/exports, no node:test, no test
// framework, no GAS services. It uses ES5-compatible syntax (var, function)
// so it loads unchanged in Node.js and Google Apps Script.
//
// Top level declares `var canonicalJsonVectors`, assigned to the global object
// (globalThis/global) in both runtimes, so it is available project-wide.
//
//   Node.js:
//     require('./test/canonical_json_vectors.js');  // defines canonicalJsonVectors
//     // then assert canonicalJson(vector.value) === vector.expected for each
//
//   GAS:
//     Paste this file into the project (e.g. CanonicalJsonVectors.gs).
//     canonicalJsonVectors is available project-wide; drive it from a QA harness.
//
// Vector shapes:
//   success: { value, expected }  -> canonicalJson(value) must === expected
//   errors:  { value, error: 'TypeError', match?: 'message substring' }
//
// NOTE: GAS cannot be executed locally, so these vectors cannot be run against
// the real GAS runtime here. They are written so the same assertions pass in
// Node.js (against webhook_server.js and hermes_link_generator.js) and, by
// construction, against the patched Code.gs canonicalJson, which mirrors the
// Node.js implementation line for line (same strings, same TypeError types).

(function () {
  'use strict';

  var examplePayload = {
    taskId: '11234567',
    formData: {
      address: '1051 Lee Road',
      nested: { accessInfo: 'TEST', importantNotes: 'TEST NOTES' },
      taskTitles: ['HVAC Repair', 'Plumbing'],
      taskTrades: ['HVAC', 'Plumbing']
    }
  };

  var expectedExample =
    '{"formData":{"address":"1051 Lee Road","nested":{"accessInfo":"TEST","importantNotes":"TEST NOTES"},"taskTitles":["HVAC Repair","Plumbing"],"taskTrades":["HVAC","Plumbing"]},"taskId":"11234567"}';

  var success = [
    { value: null, expected: 'null' },
    { value: true, expected: 'true' },
    { value: false, expected: 'false' },
    { value: 'hello', expected: '"hello"' },
    // escaping: quotes and backslash
    { value: 'with "quote" and \\backslash', expected: '"with \\"quote\\" and \\\\backslash"' },
    // escaping: control characters (deterministic across V8 builds)
    { value: 'newline\there', expected: '"newline\\there"' },
    // numbers
    { value: 42, expected: '42' },
    { value: 3.14, expected: '3.14' },
    { value: -7, expected: '-7' },
    { value: 0, expected: '0' },
    { value: 1e6, expected: '1000000' },
    // arrays
    { value: [1, 2, 3], expected: '[1,2,3]' },
    { value: [null, true, 'x'], expected: '[null,true,"x"]' },
    { value: [null], expected: '[null]' },
    { value: [], expected: '[]' },
    // objects + key ordering (sorted by code unit)
    { value: {}, expected: '{}' },
    { value: { b: 1, a: 2 }, expected: '{"a":2,"b":1}' },
    { value: { z: 1, a: 2, m: 3 }, expected: '{"a":2,"m":3,"z":1}' },
    // nested objects, recursive key ordering
    { value: { z: { y: 2, x: 1 }, a: 1 }, expected: '{"a":1,"z":{"x":1,"y":2}}' },
    // nested spec payload from the signing tests
    { value: examplePayload, expected: expectedExample },
    // Unicode: control characters are always \u-escaped (deterministic everywhere)
    { value: '\u0000', expected: '"\\u0000"' },
    { value: '\u001f', expected: '"\\u001f"' },
    // raw non-ASCII passes through each engine's JSON.stringify; both runtimes
    // are V8 so output matches (é shown raw, not \u-escaped)
    { value: 'caf\u00e9', expected: '"café"' },
    { value: { '\u00e9': 1, a: 2 }, expected: '{"a":2,"é":1}' },
    // prototype edge cases: null prototype is a plain object and is allowed
    { value: (typeof Object.create === 'function' ? Object.create(null) : { __proto__: null }), expected: '{}' },
    { value: (typeof Object.create === 'function' ? Object.create(Object.prototype) : {}), expected: '{}' }
  ];

  var errors = [
    { value: undefined, error: 'TypeError' },
    { value: function () {}, error: 'TypeError' },
    // Symbol
    { value: (typeof Symbol === 'function' ? Symbol('s') : {}), error: 'TypeError' },
    // BigInt
    { value: (typeof BigInt === 'function' ? BigInt(1) : {}), error: 'TypeError' },
    // RegExp instance: object whose prototype is RegExp.prototype, not Object.prototype
    { value: /regex/, error: 'TypeError', match: 'Only plain objects are supported' },
    // non-finite numbers
    { value: NaN, error: 'TypeError', match: 'Non-finite number' },
    { value: Infinity, error: 'TypeError', match: 'Non-finite number' },
    { value: -Infinity, error: 'TypeError', match: 'Non-finite number' },
    // undefined inside objects (silently dropped by the buggy GAS version)
    { value: { a: undefined }, error: 'TypeError' },
    { value: { a: { b: undefined } }, error: 'TypeError' },
    // invalid items inside arrays
    { value: [1, undefined, 3], error: 'TypeError' },
    { value: [1, function () {}, 3], error: 'TypeError' },
    { value: [1, NaN, 3], error: 'TypeError', match: 'Non-finite number' },
    // non-plain object (class instance)
    { value: (function () { function Foo() { this.x = 1; } return new Foo(); })(), error: 'TypeError', match: 'Only plain objects are supported' }
  ];

  var canonicalJsonVectors = {
    examplePayload: examplePayload,
    expectedExample: expectedExample,
    success: success,
    errors: errors
  };

  // Publish as a global in both Node.js and GAS.
  var target =
    typeof globalThis !== 'undefined'
      ? globalThis
      : typeof global !== 'undefined'
        ? global
        : this;
  target.canonicalJsonVectors = canonicalJsonVectors;
})();
