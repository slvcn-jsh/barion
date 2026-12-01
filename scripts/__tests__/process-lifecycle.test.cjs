const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { manageOwnedProcesses } = require('../run-ai-fallback-e2e');

function fixture() {
  const lifecycle = Object.assign(new EventEmitter(), { pid: 101, exitCode: null, signalCode: null });
  const signals = new EventEmitter();
  const stopped = []; const codes = [];
  const owner = manageOwnedProcesses(lifecycle, { signals, terminate: (pid) => stopped.push(pid), finish: (code) => codes.push(code) });
  return { lifecycle, signals, stopped, codes, owner };
}

test('interrupt during initial server startup cleans owned tree exactly once', () => {
  const f = fixture();
  f.signals.emit('SIGINT');
  f.owner.complete(1);
  assert.deepEqual(f.stopped, [101]); assert.deepEqual(f.codes, [130]);
  assert.equal(f.signals.listenerCount('SIGTERM'), 0);
});

test('unexpected lifecycle exit fails tests without terminating its old PID', () => {
  const f = fixture();
  const runner = Object.assign(new EventEmitter(), { pid: 202, exitCode: null, signalCode: null });
  f.owner.attach(runner);
  f.lifecycle.exitCode = 1;
  f.lifecycle.emit('exit', 1);
  assert.deepEqual(f.stopped, [202]); assert.deepEqual(f.codes, [1]);
});

test('successful runner exit terminates only live owned server', () => {
  const f = fixture();
  const runner = Object.assign(new EventEmitter(), { pid: 202, exitCode: null, signalCode: null });
  f.owner.attach(runner);
  runner.exitCode = 0; runner.emit('exit', 0);
  assert.deepEqual(f.stopped, [101]); assert.deepEqual(f.codes, [0]);
});
