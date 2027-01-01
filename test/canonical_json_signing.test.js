// Regression tests for canonical JSON serialization and signing-secret handling.
// Runs with: node --test (package.json "test" script)
const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const WS = require('../webhook_server.js');
const HLG = require('../hermes_link_generator.js');

function freshRequire(relPath) {
  delete require.cache[require.resolve(relPath)];
  return require(relPath);
}

const examplePayload = {
  taskId: '11234567',
  formData: {
    address: '1051 Lee Road',
    nested: { accessInfo: 'TEST', importantNotes: 'TEST NOTES' },
    taskTitles: ['HVAC Repair', 'Plumbing'],
    taskTrades: ['HVAC', 'Plumbing']
  }
};
const expectedExample =
  '{"formData":{"address":"1051 Lee Road","nested":{"accessInfo":"TEST","importantNotes":"TEST NOTES"},"taskTitles":["HVAC Repair","Plumbing"],"taskTrades":["HVAC","Plumbing"]},"taskId":"11234567"}';

describe('canonicalJson exact string matches (Node.js, identical across both files)', () => {
  const cases = [
    [null, 'null'],
    [true, 'true'],
    [false, 'false'],
    ['hello', '"hello"'],
    ['with "quote" and \\backslash', '"with \\"quote\\" and \\\\backslash"'],
    [42, '42'],
    [3.14, '3.14'],
    [-7, '-7'],
    [0, '0'],
    [[1, 2, 3], '[1,2,3]'],
    [[null, true, 'x'], '[null,true,"x"]'],
    [[], '[]'],
    [{}, '{}'],
    [{ b: 1, a: 2 }, '{"a":2,"b":1}'],
    [{ z: { y: 2, x: 1 }, a: 1 }, '{"a":1,"z":{"x":1,"y":2}}'],
    [examplePayload, expectedExample]
  ];
  for (const [value, expected] of cases) {
    it(`canonicalJson(${JSON.stringify(value)}) === ${expected}`, () => {
      assert.equal(WS.canonicalJson(value), expected);
      assert.equal(HLG.canonicalJson(value), expected);
    });
  }
});

describe('canonicalJson rejects unsupported values', () => {
  const shouldThrow = [undefined, () => {}, Symbol('s'), 1n, /regex/];
  for (const value of shouldThrow) {
    it(`throws TypeError for ${typeof value}`, () => {
      assert.throws(() => WS.canonicalJson(value), TypeError);
      assert.throws(() => HLG.canonicalJson(value), TypeError);
    });
  }
  it('throws Non-finite number in canonical JSON for NaN and Infinity', () => {
    assert.throws(() => WS.canonicalJson(NaN), /Non-finite number in canonical JSON/);
    assert.throws(() => WS.canonicalJson(Infinity), /Non-finite number in canonical JSON/);
    assert.throws(() => WS.canonicalJson(-Infinity), /Non-finite number in canonical JSON/);
    assert.throws(() => HLG.canonicalJson(NaN), /Non-finite number in canonical JSON/);
    assert.throws(() => HLG.canonicalJson(Infinity), /Non-finite number in canonical JSON/);
  });
  it('throws Only plain objects are supported for non-plain objects', () => {
    class Foo {
      constructor() { this.x = 1; }
    }
    assert.throws(() => WS.canonicalJson(new Foo()), /Only plain objects are supported/);
    assert.throws(() => HLG.canonicalJson(new Foo()), /Only plain objects are supported/);
    // null prototype is a plain object and is allowed
    assert.equal(WS.canonicalJson(Object.create(null)), '{}');
    assert.equal(HLG.canonicalJson(Object.create(null)), '{}');
  });
  it('rejects undefined/function/symbol/bigint inside arrays and nested objects', () => {
    assert.throws(() => WS.canonicalJson([1, undefined, 3]), TypeError);
    assert.throws(() => WS.canonicalJson([1, () => {}, 3]), TypeError);
    assert.throws(() => WS.canonicalJson([1, Symbol('s'), 3]), TypeError);
    assert.throws(() => WS.canonicalJson([1, 2n, 3]), TypeError);
    assert.throws(() => WS.canonicalJson({ a: { b: undefined } }), TypeError);
    assert.throws(() => HLG.canonicalJson([1, undefined, 3]), TypeError);
    assert.throws(() => HLG.canonicalJson({ a: { b: undefined } }), TypeError);
  });
});

describe('canonicalJson is byte-identical between webhook_server.js and hermes_link_generator.js', () => {
  it('matches on the nested spec payload', () => {
    assert.equal(WS.canonicalJson(examplePayload), HLG.canonicalJson(examplePayload));
    assert.equal(WS.canonicalJson(examplePayload), expectedExample);
  });
});

describe('signing secret fail-safe (missing / empty secret never computes HMAC with empty string)', () => {
  const origEnv = process.env.SIGNING_SECRET;
  const origHermes = process.env.HERMES_SIGNING_SECRET;

  afterEach(() => {
    if (origEnv === undefined) delete process.env.SIGNING_SECRET;
    else process.env.SIGNING_SECRET = origEnv;
    if (origHermes === undefined) delete process.env.HERMES_SIGNING_SECRET;
    else process.env.HERMES_SIGNING_SECRET = origHermes;
  });

  const validClaims = {
    taskId: '12345678',
    techId: '3572565',
    propertyId: '568713',
    formData: { address: '1051 Lee Road' },
    iat: Date.now(),
    exp: Date.now() + 24 * 60 * 60 * 1000
  };

  it('webhook verifySignedToken returns null (no throw) when SIGNING_SECRET missing', () => {
    delete process.env.SIGNING_SECRET;
    const mod = freshRequire('../webhook_server.js');
    assert.equal(mod.verifySignedToken('header.payload.sig'), null);
    assert.equal(mod.verifySignedToken(''), null);
  });

  it('webhook verifySignedToken returns null (no throw) when SIGNING_SECRET is empty', () => {
    process.env.SIGNING_SECRET = '';
    const mod = freshRequire('../webhook_server.js');
    assert.equal(mod.verifySignedToken('header.payload.sig'), null);
  });

  it('webhook verifySignedToken rejects a previously valid token when secret removed', () => {
    process.env.SIGNING_SECRET = 'test-secret-do-not-commit';
    const mod = freshRequire('../webhook_server.js');
    const token = mod.generateSignedToken(validClaims);
    assert.equal(typeof token, 'string');
    assert.equal(mod.verifySignedToken(token).taskId, '12345678');
    // tampered signature is rejected
    const parts = token.split('.');
    parts[2] = 'tamperedsignaturexxxxxxxx';
    assert.equal(mod.verifySignedToken(parts.join('.')), null);
    // removing the secret fails safely instead of HMAC-ing with empty string
    delete process.env.SIGNING_SECRET;
    const mod2 = freshRequire('../webhook_server.js');
    assert.equal(mod2.verifySignedToken(token), null);
  });

  it('webhook generateSignedToken throws when SIGNING_SECRET missing', () => {
    delete process.env.SIGNING_SECRET;
    const mod = freshRequire('../webhook_server.js');
    assert.throws(() => mod.generateSignedToken(validClaims), /SIGNING_SECRET/);
  });

  it('hermes_link_generator verifyToken returns invalid (no throw) when secret missing', () => {
    delete process.env.SIGNING_SECRET;
    delete process.env.HERMES_SIGNING_SECRET;
    const mod = freshRequire('../hermes_link_generator.js');
    const res = mod.verifyToken('header.payload.sig');
    assert.equal(res.valid, false);
    assert.equal(res.error, 'Signing secret not configured');
  });

  it('hermes_link_generator verifyToken returns invalid when secret is empty', () => {
    process.env.SIGNING_SECRET = '';
    const mod = freshRequire('../hermes_link_generator.js');
    const res = mod.verifyToken('header.payload.sig');
    assert.equal(res.valid, false);
    assert.equal(res.error, 'Signing secret not configured');
  });

  it('hermes_link_generator verifyToken rejects a previously valid token when secret removed', () => {
    process.env.SIGNING_SECRET = 'test-secret-do-not-commit';
    const mod = freshRequire('../hermes_link_generator.js');
    const token = mod.generateSignedToken(validClaims);
    assert.equal(mod.verifyToken(token).valid, true);
    delete process.env.SIGNING_SECRET;
    const mod2 = freshRequire('../hermes_link_generator.js');
    assert.equal(mod2.verifyToken(token).valid, false);
  });

  it('hermes_link_generator generateSignedToken throws when secret missing', () => {
    delete process.env.SIGNING_SECRET;
    delete process.env.HERMES_SIGNING_SECRET;
    const mod = freshRequire('../hermes_link_generator.js');
    assert.throws(() => mod.generateSignedToken(validClaims), /HERMES_SIGNING_SECRET/);
  });
});
