import assert from 'node:assert/strict';
import test from 'node:test';

test('runtime copies share process shutdown hooks', async () => {
  const events = ['SIGINT', 'SIGTERM', 'SIGQUIT', 'disconnect', 'beforeExit'];
  const counts = () => events.map(event => process.listenerCount(event));
  const before = counts();
  await import('../lib/application/runtime/store.js');
  const initial = counts();
  assert.deepEqual(
    initial,
    before.map(count => count + 1)
  );
  for (let copy = 0; copy < 12; copy++) {
    await import(`../lib/application/runtime/store.js?copy=${copy}`);
    assert.deepEqual(counts(), initial);
  }
});
