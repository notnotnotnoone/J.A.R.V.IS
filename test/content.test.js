import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';

const SCRIPT = readFileSync(join(import.meta.dirname, '..', 'extension', 'content.js'), 'utf8');
const HOUR = 60 * 60 * 1000;

// Runs content.js against a fake page, extension and clock.
async function open(answers = {}) {
  const page = { items: [{ url: 'u1', score: 1, comments: 0, views: null }] };
  const app = { watch: { known: [], pending: [] }, observe: true, ...answers };
  const messages = [];
  const timers = new Map();
  let now = 1_000_000;
  let ids = 0;
  let changed;
  let watching = true;
  const runtime = {
    id: 'extension',
    sendMessage: async (message) => {
      messages.push(message);
      return app[message.type];
    },
  };
  const settle = () => new Promise((done) => setImmediate(done));

  vm.runInNewContext(SCRIPT, {
    chrome: { runtime },
    document: { documentElement: {} },
    location: {},
    jarvisRead: { page: () => page.items.map((item) => ({ ...item })), wanted: (items) => items },
    Date: { now: () => now },
    setTimeout: (fn, delay) => {
      timers.set(++ids, { fn, at: now + delay });
      return ids;
    },
    clearTimeout: (id) => timers.delete(id),
    MutationObserver: class {
      constructor(fn) { changed = fn; }
      observe() {}
      disconnect() { watching = false; }
    },
  });
  await settle();

  return {
    page, app, runtime, timers,
    change: () => { if (watching) changed(); },
    get watching() { return watching; },
    count: (type) => messages.filter((message) => message.type === type).length,
    async pass(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timers.delete(next[0]);
        now = Math.max(now, next[1].at);
        next[1].fn();
        await settle();
      }
      now = end;
    },
  };
}

test('reads on load, then at most every 2 seconds while the page changes', async () => {
  const tab = await open();
  assert.equal(tab.count('observe'), 1);
  tab.page.items.push({ url: 'u2', score: 1, comments: 0, views: null });
  tab.change();
  tab.change();
  await tab.pass(1999);
  assert.equal(tab.count('observe'), 1);
  await tab.pass(1);
  assert.equal(tab.count('observe'), 2);
  assert.equal(tab.timers.size, 0);
});

test('asks for the watch list at most every 15 seconds', async () => {
  const tab = await open();
  for (let n = 0; n < 7; n++) {
    tab.change();
    await tab.pass(2000);
  }
  assert.equal(tab.count('watch'), 1);
  tab.change();
  await tab.pass(2000);
  assert.equal(tab.count('watch'), 2);
});

test('changed numbers are sent once a minute, unchanged ones every six hours', async () => {
  const tab = await open();
  const change = async (score) => {
    tab.page.items[0].score = score;
    tab.change();
    await tab.pass(2000);
  };
  await change(2);
  assert.equal(tab.count('observe'), 1);
  await tab.pass(58_000);
  await change(3);
  assert.equal(tab.count('observe'), 2);
  await tab.pass(5 * HOUR);
  await change(3);
  assert.equal(tab.count('observe'), 2);
  await tab.pass(HOUR);
  await change(3);
  assert.equal(tab.count('observe'), 3);
});

test('a still page tries again when the app was not running', async () => {
  const tab = await open({ watch: null });
  assert.equal(tab.count('observe'), 0);
  tab.app.watch = { known: [], pending: [] };
  await tab.pass(30_000);
  assert.equal(tab.count('observe'), 1);
  assert.equal(tab.timers.size, 0);
});

test('a send that failed is tried again', async () => {
  const tab = await open({ observe: null });
  tab.app.observe = true;
  await tab.pass(30_000);
  assert.equal(tab.count('observe'), 2);
  await tab.pass(HOUR);
  assert.equal(tab.count('observe'), 2);
});

test('goes quiet when the extension is reloaded', async () => {
  const tab = await open();
  tab.runtime.id = undefined;
  tab.change();
  await tab.pass(HOUR);
  assert.equal(tab.watching, false);
  assert.equal(tab.count('observe'), 1);
});
