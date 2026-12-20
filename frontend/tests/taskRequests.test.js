import test from 'node:test';
import assert from 'node:assert/strict';
import { latestRequest, pollTask } from '../src/taskRequests.js';

test('a late worksheet reload cannot replace a newer snapshot or a closed dataset', async () => {
  const request = latestRequest();
  const values = [];
  const old = Promise.withResolvers();
  const first = request.run(
    () => old.promise,
    (v) => values.push(v),
    assert.fail
  );
  await request.run(
    async () => 2,
    (v) => values.push(v),
    assert.fail
  );
  old.resolve(1);
  await first;
  const closing = request.run(
    async () => 3,
    (v) => values.push(v),
    assert.fail
  );
  request.cancel();
  await closing;
  assert.deepEqual(values, [2]);
});

test('polling waits for the active request, ignores late responses and stops on cleanup', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const waiting = Promise.withResolvers();
  let count = 0;
  const stop = pollTask(
    async () => {
      count++;
      return waiting.promise;
    },
    assert.fail,
    assert.fail,
    100
  );
  t.mock.timers.tick(500);
  assert.equal(count, 1);
  stop();
  waiting.resolve('closed');
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(500);
  assert.equal(count, 1);
});

test('transient errors are reported and the next poll succeeds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const seen = [];
  const stop = pollTask(
    async () => {
      if (!seen.length) throw new Error('offline');
      return 1;
    },
    (v) => seen.push(v),
    (e) => seen.push(e.message),
    100
  );
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(100);
  await new Promise((resolve) => setImmediate(resolve));
  stop();
  assert.deepEqual(seen, ['offline', 1]);
});
test('a terminal task stops polling without waiting for navigation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const stop = pollTask(
    async () => ++calls,
    () => false,
    assert.fail,
    100
  );
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(500);
  stop();
  assert.equal(calls, 1);
});
