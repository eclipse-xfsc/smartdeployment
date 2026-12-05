// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createRealtimeConnection, createRefreshQueue} from '../charts-runtime/files/ui/realtime.mjs';

test('refresh hints survive a foreground operation and coalesce during a slow refresh', async () => {
  let busy = true, count = 0, release;
  const timers = new Map(); let seq = 0;
  const q = createRefreshQueue({isBusy: () => busy,
    refresh: () => { count++; return new Promise(resolve => { release = resolve; }); },
    timers: {setTimeout(fn) { timers.set(++seq, fn); return seq; }, clearTimeout(id) { timers.delete(id); }}});
  const tick = async () => { const [id, fn] = timers.entries().next().value; timers.delete(id); fn(); await new Promise(resolve => setImmediate(resolve)); };
  q.request(); q.request(); assert.equal(count, 0); assert.equal(timers.size, 1);
  busy = false; await tick(); assert.equal(count, 1);
  q.request(); q.request(); assert.equal(count, 1);
  release(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(timers.size, 1); await tick(); assert.equal(count, 2);
  q.request(); q.close(); release(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(timers.size, 0); q.request(); assert.equal(count, 2);
});

function fixture(authenticate) {
  const queue = new Map(), states = [], scheduled = [];
  let seq = 0, calls = 0, hints = 0, signedOut = 0;
  const socket = new EventEmitter();
  socket.connected = false;
  socket.connect = () => { calls++; };
  socket.disconnect = () => { socket.connected = false; socket.emit('disconnect'); };
  const controller = createRealtimeConnection({
    io: (_url, options) => {
      assert.equal(options.autoConnect, false);
      assert.equal(options.timeout, 5000);
      return socket;
    }, authenticate, clientId: 'test-client',
    onState: value => states.push(value), onHint: () => hints++,
    onAuthRequired: () => signedOut++,
    timers: {
      setTimeout(fn, delay) { scheduled.push({id:++seq, delay}); queue.set(seq, fn); return seq; },
      clearTimeout(id) { queue.delete(id); scheduled.find(x => x.id === id).cancelled = true; }
    }
  });
  return {controller, socket, queue, states, get delays() { return scheduled.filter(x => !x.cancelled).map(x => x.delay); },
    get calls() { return calls; }, get hints() { return hints; }, get signedOut() { return signedOut; },
    async retry() {
      assert.equal(queue.size, 1);
      const [id, fn] = queue.entries().next().value;
      queue.delete(id); fn();
      await new Promise(resolve => setImmediate(resolve));
    }
  };
}

test('network loss reconnects with fresh CSRF and resyncs without duplicating listeners', async () => {
  let authCalls = 0;
  const f = fixture(async () => `csrf-${++authCalls}`);
  await Promise.all([f.controller.connect(), f.controller.connect()]);
  assert.equal(f.calls, 1);
  f.socket.connected = true; f.socket.emit('connect');
  await f.controller.connect();
  assert.equal(authCalls, 1, 'a healthy connection is retained');
  f.socket.disconnect(); f.socket.emit('connect_error', Error('offline'));
  assert.equal(f.queue.size, 1);
  await f.retry();
  assert.equal(f.socket.auth.csrfToken, 'csrf-2');
  assert.equal(f.calls, 2);
  f.socket.connected = true; f.socket.emit('connect');
  assert.equal(f.hints, 2);
  assert.equal(f.socket.listenerCount('ui:hint'), 1);
  f.controller.disconnect();
  assert.equal(f.queue.size, 0);
  assert.equal(f.socket.listenerCount('ui:hint'), 0);
});

test('a hung authentication request is aborted and cannot stall reconnection', async () => {
  let firstSignal, calls = 0;
  const f = fixture(signal => {
    if (++calls > 1) return Promise.resolve('fresh-token');
    firstSignal = signal;
    return new Promise(() => {});
  });
  const first = f.controller.connect();
  assert.equal(firstSignal.aborted, false);
  await f.retry(); // Authentication deadline.
  await first;
  assert.equal(firstSignal.aborted, true);
  assert.equal(f.calls, 0);
  await f.retry(); // Backoff then a new authentication attempt.
  assert.equal(f.calls, 1);
  assert.equal(f.socket.auth.csrfToken, 'fresh-token');
  assert.equal(f.queue.size, 0);
  f.controller.disconnect();
});

test('authentication service outages retry with capped delay and stop on expired session', async () => {
  let expired = false;
  const f = fixture(async () => { if (expired) return null; throw Error('offline'); });
  await f.controller.connect();
  for (let i = 0; i < 6; i++) await f.retry();
  assert.deepEqual(f.delays, [1000, 2000, 4000, 5000, 5000, 5000, 5000]);
  expired = true;
  await f.retry();
  assert.equal(f.signedOut, 1);
  assert.equal(f.queue.size, 0);
  assert.equal(f.calls, 0);
  await f.controller.connect();
  assert.equal(f.signedOut, 1);
});

test('sign-out cancels a queued retry and an authentication request in flight', async () => {
  let resolve;
  const f = fixture(() => new Promise(done => { resolve = done; }));
  const attempt = f.controller.connect();
  f.controller.disconnect(); resolve('late-secret'); await attempt;
  assert.equal(f.calls, 0);
  assert.equal(f.queue.size, 0);
  const g = fixture(async () => 'token');
  await g.controller.connect(); g.socket.emit('connect_error');
  assert.equal(g.queue.size, 1);
  g.controller.disconnect();
  assert.equal(g.queue.size, 0);
});
