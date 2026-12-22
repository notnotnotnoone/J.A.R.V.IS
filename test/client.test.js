import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countXChars } from '../server/slop.ts';
import { connect, xLength } from '../web/client.js';

class FakeEvents {
  static CLOSED = 2;
  static last;
  readyState = 1;
  handlers = {};
  constructor() {
    FakeEvents.last = this;
  }
  addEventListener(name, fn) {
    this.handlers[name] = fn;
  }
}

const settle = () => new Promise((done) => setImmediate(done));

test('subscribers hear when the connection drops and when it returns', async (t) => {
  let now = 0;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ now: ++now }));
  globalThis.EventSource = FakeEvents;
  t.after(() => delete globalThis.EventSource);

  const client = connect();
  const heard = [];
  client.subscribe((state) => heard.push([state.now, client.connected]));
  assert.equal(client.state, null);
  assert.equal(client.connected, false);

  const { handlers } = FakeEvents.last;
  handlers.open();
  await settle();
  handlers.error();
  handlers.error();
  handlers.open();
  await settle();
  assert.deepEqual(heard, [[1, true], [1, false], [2, true]]);
});

test('nothing is announced before the first state has loaded', async () => {
  globalThis.EventSource = FakeEvents;
  const client = connect();
  let calls = 0;
  client.subscribe(() => calls++);
  FakeEvents.last.handlers.error();
  assert.equal(calls, 0);
  delete globalThis.EventSource;
});

test('a listener that throws does not stop the others', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ now: 1 }));
  const errors = t.mock.method(console, 'error', () => {});
  globalThis.EventSource = FakeEvents;
  t.after(() => delete globalThis.EventSource);
  const client = connect();
  let calls = 0;
  client.subscribe(() => { throw new Error('broken view'); });
  client.subscribe(() => calls++);
  FakeEvents.last.handlers.open();
  await settle();
  assert.equal(calls, 1);
  assert.equal(errors.mock.callCount(), 1);
});

test('the page counts X characters the way the app does', () => {
  const link = 'https://github.com/someone/a-long-repo-name';
  assert.equal(xLength(`See ${link}.`), 28);
  for (const text of ['', 'plain', `See ${link}.`, `(${link})\r\nwww.a.dev, done`, `${link} ${link}`, 'emoji \u{1F5A5}']) {
    assert.equal(xLength(text), countXChars(text), text);
  }
});
