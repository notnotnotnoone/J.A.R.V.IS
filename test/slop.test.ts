import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkSlop } from '../server/slop.ts';

const clean = { platform: 'reddit' as const, title: 'A lid-shut companion for coding agents',
  body: 'It suspends every process except the one your agent runs in. Battery drain drops because nothing else wakes the CPU.' };

function reddit(body: string, title = clean.title) {
  return { ...clean, title, body };
}

function x(body: string) {
  return { platform: 'x' as const, title: '', body };
}

test('clean text has no problems', () => {
  assert.deepEqual(checkSlop(clean), []);
});

test('flags banned words by name', () => {
  assert.deepEqual(checkSlop(reddit('A seamless tool.')), ['Remove "seamless"']);
});

test('matches whole words only', () => {
  assert.deepEqual(
    checkSlop(reddit('He unlocked the door and parked by the robust-looking gate.')),
    ['Remove "robust"'],
  );
});

test('flags multi-word phrases across case', () => {
  assert.deepEqual(checkSlop(reddit('This is a Game Changer for teams.')), ['Remove "game changer"']);
});

test('reports a phrase once, as written in the list', () => {
  assert.deepEqual(checkSlop(reddit('A game-changer stays a game-changer.')), ['Remove "game-changer"']);
  assert.deepEqual(
    checkSlop(reddit('A game-changer stays a game-changer, unlike a game changer.')),
    ['Remove "game changer"', 'Remove "game-changer"'],
  );
});

test('matches curly and straight apostrophes alike', () => {
  assert.deepEqual(
    checkSlop(reddit('Here’s the thing: in today’s world it is easy.')),
    ['Remove "here\'s the thing"', 'Remove "in today\'s world"'],
  );
});

test('flags emoji', () => {
  assert.deepEqual(checkSlop(reddit('Ship it 🚀')), ['Remove the emoji']);
});

test('does not treat digits, # or * as emoji', () => {
  assert.deepEqual(checkSlop(reddit('Issue #12 took 3 * 4 tries.')), []);
});

test('flags exclamation marks', () => {
  assert.deepEqual(checkSlop(reddit('Ship it!')), ['Remove the exclamation marks']);
  assert.deepEqual(checkSlop(reddit('Check `a !== b` and `color: red !important`.')), []);
  assert.deepEqual(checkSlop(reddit('Compare a !== b, or write color: red !important.')), []);
});

test('flags hashtags', () => {
  assert.deepEqual(checkSlop(reddit('Try it #buildinpublic')), ['Remove the hashtags']);
});

test('allows one em dash and flags two', () => {
  assert.deepEqual(checkSlop(reddit('One — em dash is fine.')), []);
  assert.deepEqual(checkSlop(reddit('Two — em dashes — are not.')), ['Use at most one em dash']);
});

test('flags a not-just-but contrast', () => {
  assert.deepEqual(
    checkSlop(reddit('It is not just a router, it is a mindset.')),
    ['Rewrite the "not just X, it is Y" sentence'],
  );
  assert.deepEqual(
    checkSlop(reddit('It is not just a router, it’s a mindset.')),
    ['Rewrite the "not just X, it is Y" sentence'],
  );
});

test('flags stock openers', () => {
  for (const body of [
    'Excited to announce a small release.',
    'I built this because I was frustrated with slow tools.',
    'Ever wondered why the laptop wakes up?',
  ]) {
    assert.deepEqual(checkSlop(reddit(body)), ['Open with a fact instead of a stock opener']);
  }
});

test('flags an X post over 280 characters', () => {
  assert.deepEqual(checkSlop(x('a'.repeat(281))), ['Cut it to 280 characters, it is 281']);
  assert.deepEqual(checkSlop(x('a'.repeat(280))), []);
});

test('counts a link as 23 characters', () => {
  const link = 'https://example.com/';
  assert.equal(link.length, 20);
  assert.deepEqual(checkSlop(x('a'.repeat(257) + ' ' + link)), ['Cut it to 280 characters, it is 281']);
  assert.deepEqual(checkSlop(x('a'.repeat(256) + ' ' + link)), []);
  assert.deepEqual(
    checkSlop(x('a'.repeat(257) + ' https://example.com/' + 'x'.repeat(80))),
    ['Cut it to 280 characters, it is 281'],
  );
});

test('flags a Reddit post over 250 words', () => {
  assert.deepEqual(
    checkSlop(reddit(Array(251).fill('word').join(' '))),
    ['Cut it to 250 words, it is 251'],
  );
  assert.deepEqual(checkSlop(reddit(Array(250).fill('word').join(' '))), []);
});

test('reports each banned word once, in the order of the list', () => {
  assert.deepEqual(
    checkSlop(reddit('A robust seamless tool. It is seamless, powerful and robust.')),
    ['Remove "seamless"', 'Remove "robust"', 'Remove "powerful"'],
  );
});

test('ignores banned words inside backticks and links', () => {
  assert.deepEqual(
    checkSlop(reddit('Run `seamless` or visit https://example.com/seamless and [this tool](https://example.com/robust).')),
    [],
  );
});

test('reports problems in the listed order', () => {
  const body = 'Excited to announce a seamless tool! 🚀 #buildinpublic — x — y. It is not just fast, it is magic. ' + 'a'.repeat(300);
  assert.deepEqual(checkSlop(x(body)), [
    'Remove "seamless"',
    'Remove the emoji',
    'Remove the exclamation marks',
    'Remove the hashtags',
    'Use at most one em dash',
    'Rewrite the "not just X, it is Y" sentence',
    'Open with a fact instead of a stock opener',
    `Cut it to 280 characters, it is ${body.length}`,
  ]);
});

test('checks the text of a link, which readers see', () => {
  assert.deepEqual(checkSlop(reddit('[Our seamless tool!](https://x.dev/a)')),
    ['Remove "seamless"', 'Remove the exclamation marks']);
});

test('sees an exclamation mark right after a link', () => {
  assert.deepEqual(checkSlop(reddit('Try it at https://example.com!')), ['Remove the exclamation marks']);
});

test('flags every common form of the contrast', () => {
  for (const body of [
    'It isn’t just a router, it\'s a mindset.',
    'It is not just for Node.js apps, it is for everything.',
    'It is not just a router — it is a mindset.',
    'It is not just a router\nbut also a cache.',
  ]) {
    assert.deepEqual(checkSlop(reddit(body)), ['Rewrite the "not just X, it is Y" sentence'], body);
  }
});

test('leaves a plain sentence with a later "but" alone', () => {
  assert.deepEqual(checkSlop(reddit('It is not just my laptop, I tried two others but saw the same drain.')), []);
  assert.deepEqual(checkSlop(reddit('It is not just my laptop. Later, it is every laptop.')), []);
});

test('tells symbols from emoji', () => {
  assert.deepEqual(checkSlop(reddit('Works on Windows™ © 2026, a ↔ b.')), []);
  assert.deepEqual(checkSlop(reddit('Hello \u{1F1FA}\u{1F1F8}')), ['Remove the emoji']);
  assert.deepEqual(checkSlop(reddit('Go ↔️')), ['Remove the emoji']);
});

test('does not treat C includes or page anchors as hashtags', () => {
  assert.deepEqual(checkSlop(reddit('Add #include <new> and see docs/setup#install.')), []);
});

test('flags stock openers with a lead-in', () => {
  for (const body of ["I'm so excited to announce v2.", '**Excited to announce** v2.']) {
    assert.deepEqual(checkSlop(reddit(body)), ['Open with a fact instead of a stock opener'], body);
  }
});
