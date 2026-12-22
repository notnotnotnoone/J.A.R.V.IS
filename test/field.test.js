import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { parseHTML } from 'linkedom';
import { h, render } from 'preact';
import { useField } from '../views/plain/field.js';

const { document } = parseHTML('<html><body></body></html>');
globalThis.document = document;
const page = new EventTarget();
globalThis.addEventListener = page.addEventListener.bind(page);
globalThis.removeEventListener = page.removeEventListener.bind(page);

let names = 0;

// Shows one field, as a post screen would. `app` is the server: what it has, and whether it answers.
function open(t, app, key = `field ${++names}`) {
  const root = document.createElement('div');
  let field;
  let connected = true;
  const save = async (text) => {
    app.asked.push(text);
    if (app.gate) await app.gate;
    if (!app.up) return false;
    app.text = text;
    return true;
  };
  function Screen({ server, on }) {
    field = useField(key, server, save, on);
    return null;
  }
  const show = () => render(h(Screen, { server: app.text, on: connected }), root);
  const leave = () => render(null, root);
  show();
  t.after(leave);
  const element = {};
  return {
    key, leave,
    get text() { return field.text; },
    flush: () => field.flush(),
    focus: () => field.props.onFocus(),
    type: (value) => field.props.onInput({ currentTarget: { value } }),
    blur: () => field.props.onBlur({ currentTarget: element }),
    async update(next = {}) {
      if ('connected' in next) connected = next.connected;
      show();
      await wait(80);
    },
  };
}

const server = (text) => ({ text, up: true, asked: [], gate: null });

test('saves once, a moment after typing stops', async (t) => {
  const app = server('old');
  const field = open(t, app);
  field.type('n');
  field.type('new');
  assert.deepEqual(app.asked, []);
  await wait(750);
  assert.deepEqual(app.asked, ['new']);
});

test('a live update never replaces text being typed, and shows once the field is left', async (t) => {
  const app = server('old');
  const field = open(t, app);
  field.focus();
  app.text = 'from elsewhere';
  await field.update();
  assert.equal(field.text, 'old');
  field.blur();
  await field.update();
  assert.equal(field.text, 'from elsewhere');
  field.focus();
  field.type('mine');
  app.text = 'elsewhere again';
  await field.update();
  assert.equal(field.text, 'mine');
});

test('an older save never lands after a newer one', async (t) => {
  const app = server('old');
  const field = open(t, app);
  let release;
  app.gate = new Promise((done) => { release = done; });
  field.type('one');
  field.flush();
  field.type('two');
  const last = field.flush();
  release();
  await last;
  assert.deepEqual(app.asked, ['one', 'two']);
  assert.equal(app.text, 'two');
});

test('text typed while the app is down survives leaving the screen, and saves on the way back', async (t) => {
  const app = server('old');
  const first = open(t, app);
  app.up = false;
  first.type('precious');
  first.leave();
  await wait(20);
  assert.equal(app.text, 'old');

  app.up = true;
  const second = open(t, app, first.key);
  assert.equal(second.text, 'precious');
  await second.update();
  assert.equal(app.text, 'precious');

  second.leave();
  app.text = 'changed later';
  assert.equal(open(t, app, first.key).text, 'changed later');
});

test('text that failed to save is sent again when the connection returns', async (t) => {
  const app = server('old');
  const field = open(t, app);
  await field.update();
  app.up = false;
  field.type('precious');
  await field.flush();
  await field.update({ connected: false });
  app.up = true;
  await field.update({ connected: true });
  assert.equal(app.text, 'precious');
});

test('closing the page saves at once, and a closed screen stops listening', async (t) => {
  const app = server('old');
  const field = open(t, app);
  await field.update();
  field.type('last words');
  page.dispatchEvent(new Event('pagehide'));
  await wait(0);
  assert.deepEqual(app.asked, ['last words']);
  field.leave();
  page.dispatchEvent(new Event('pagehide'));
  await wait(0);
  assert.equal(app.asked.length, 1);
});
