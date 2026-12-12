// wake(): a hosted demo that has slept answers 502, 503 or 504 while it starts; it's asked again
// until it answers otherwise, or the time runs out. A fake server and clock, so nothing waits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wake } from '../wake.js';

/** A server that gives `statuses` in turn (an Error is a request that fails), and a clock that sleeps instantly. */
function fake(statuses) {
  let at = 0;
  const asked = [];
  return {
    asked,
    fetch: async (url) => {
      asked.push(at);
      const next = statuses.shift();
      if (next instanceof Error) throw next;
      return { status: next };
    },
    sleep: async (ms) => { at += ms; },
    now: () => at,
  };
}

test('a demo waking up is asked again until it answers', async () => {
  const f = fake([502, 503, 504, 200]);
  assert.deepEqual(await wake('https://demo.example/', { ...f, every: 5000 }), { status: 200 });
  assert.deepEqual(f.asked, [0, 5000, 10000, 15000]);
});

test('an answer that isn’t waking up is the answer, at once', async () => {
  for (const status of [200, 301, 404, 500]) {
    const f = fake([status, 200]);
    assert.deepEqual(await wake('https://demo.example/', f), { status });
    assert.equal(f.asked.length, 1, `${status}: asked once`);
  }
});

test('one still waking when the time runs out gives its last answer', async () => {
  const f = fake(Array(100).fill(502));
  assert.deepEqual(await wake('https://demo.example/', { ...f, within: 20000, every: 5000 }), { status: 502 });
  assert.deepEqual(f.asked, [0, 5000, 10000, 15000, 20000]);
});

test('a request that fails (offline) is reported, not retried', async () => {
  const error = new TypeError('fetch failed');
  const f = fake([error, 200]);
  assert.deepEqual(await wake('https://demo.example/', f), { error });
  assert.equal(f.asked.length, 1);
});
