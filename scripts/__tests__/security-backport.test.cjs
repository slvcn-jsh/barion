const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { applySecurityBackport, isSecurityBackportApplied } = require('../apply-security-backports');
const decode = require('decode-uri-component');
const queryString = require('query-string');

test('installed Router decoder has the documented upstream security backport', () => {
  assert.equal(isSecurityBackportApplied(), true, 'Run npm ci or node scripts/apply-security-backports.js');
  applySecurityBackport();
  assert.equal(isSecurityBackportApplied(), true);
});

test('CommonJS consumer preserves valid Unicode, malformed runs and query-string API', () => {
  for (const [input, expected] of [['st%C3%A5le', 'ståle'], ['%st%C3%A5le%', '%ståle%'], ['%%7Bst%C3%A5le%7D%', '%{ståle}%'], ['%C2', '\uFFFD'], ['%FE%FF', '\uFFFD\uFFFD'], ['%ED%A0%80', '%ED%A0%80']]) assert.equal(decode(input), expected);
  assert.deepEqual({ ...queryString.parse('topic=st%C3%A5le&bad=%ED%A0%80') }, { bad: '%ED%A0%80', topic: 'ståle' });
  assert.throws(() => decode(null), TypeError);
});

test('upstream decoder completes adversarial malformed percent runs within bounded work', () => {
  // A synchronous decoder regression must be killable; a test timer cannot
  // interrupt JavaScript blocking its own event loop.
  const result = spawnSync(process.execPath, ['-e', "const assert=require('node:assert/strict'); const decode=require('decode-uri-component'); assert.equal(decode('%ED%A0%80%C3%A5'.repeat(3000)), '%ED%A0%80å'.repeat(3000));"], { timeout: 2000, encoding: 'utf8', windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr?.slice(0, 300));
});
