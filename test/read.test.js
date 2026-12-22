import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseHTML } from 'linkedom';
import { matchText } from '../server/observe.ts';
import { parsePostUrl } from '../server/platforms.ts';

await import('../extension/read.js');
const { jarvisRead } = globalThis;

const read = (name, address) => {
  const html = readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
  return jarvisRead.page(parseHTML(html).document, new URL(address));
};
const item = (url, title, text, score, comments, views) => ({ url, title, text, score, comments, views });

test('Reddit: one post', () => {
  assert.deepEqual(read('reddit-post', 'https://www.reddit.com/r/windows/comments/1abc2d/i_made_a_lid_tool/'), [
    item('https://www.reddit.com/r/windows/comments/1abc2d/i_made_a_lid_tool/', 'I made a lid tool', '', 42, 7, null),
  ]);
});

test('Reddit: several posts, and a missing count is null, not 0', () => {
  const items = read('reddit-list', 'https://www.reddit.com/');
  assert.deepEqual(items.map((i) => [i.title, i.score, i.comments]), [
    ['I made a lid tool', 0, 0],
    ['No counts yet', null, null],
  ]);
});

test('old Reddit reads posts and leaves comments alone', () => {
  assert.deepEqual(read('reddit-old', 'https://old.reddit.com/r/windows/'), [
    item('https://old.reddit.com/r/windows/comments/1abc2d/i_made_a_lid_tool/', 'I made a lid tool', '', 1204, 31, null),
    item('https://old.reddit.com/r/laptops/comments/9zzz9z/no_counts_yet/', 'No counts yet', '', null, null, null),
  ]);
});

test('X: text and counts of each tweet, never the quoted one', () => {
  assert.deepEqual(read('x', 'https://x.com/home'), [
    item('https://x.com/someone/status/1800000000000000001', '',
      'Shut the lid, keep working. https://github.com/someone/lid…', 12, 3, 1204),
    item('https://x.com/other/status/1800000000000000002', '', '', null, null, 5),
  ]);
});

test('HN list page', () => {
  assert.deepEqual(read('hn-list', 'https://news.ycombinator.com/news'), [
    item('https://news.ycombinator.com/item?id=101', 'Show HN: Keep working with the lid shut', '', 163, 48, null),
    item('https://news.ycombinator.com/item?id=102', 'Ask HN: One point, no comments?', '', 1, 0, null),
    item('https://news.ycombinator.com/item?id=103', 'Somewhere is hiring', '', null, null, null),
  ]);
});

test('HN item page', () => {
  assert.deepEqual(read('hn-item', 'https://news.ycombinator.com/item?id=101'), [
    item('https://news.ycombinator.com/item?id=101', 'Show HN: Keep working with the lid shut', '', 165, 50, null),
  ]);
});

test('a page with none of these gives nothing', () => {
  for (const address of [
    'https://www.reddit.com/', 'https://old.reddit.com/', 'https://x.com/', 'https://news.ycombinator.com/',
  ]) {
    assert.deepEqual(read('empty', address), [], address);
  }
});

test('long text is cut so a full batch stays small', () => {
  const long = 'word '.repeat(2000);
  const { document } = parseHTML(
    `<html><body><shreddit-post permalink="/r/a/comments/abc/x/" post-title="${long}"></shreddit-post></body></html>`,
  );
  const [found] = jarvisRead.page(document, new URL('https://www.reddit.com/'));
  assert.ok(found.title.length <= 500);
});

const INPUTS = [
  ['reddit', 'I made a lid tool!', ''],
  ['hn', 'Show HN: Keep working — with the lid shut (v2.0)', ''],
  ['reddit', '  Éclair, naïve café  ', 'ignored'],
  ['hn', 'https://example.com/is-a-title', ''],
  ['x', 'ignored', 'Shut the lid https://github.com/someone/lid'],
  ['x', '', 'Shut the lid https://github.com/someone/l…'],
  ['x', '', 'Shut the lid t.co/AbC123'],
  ['x', '', 'Shut the lid github.com/someone/lid and keep working'],
  ['x', '', `Line one\nLine two: ${'a long tail of words '.repeat(8)}`],
  ['x', '', '🚀 !!! ---'],
];

test('the extension and the app make the same match text', () => {
  assert.equal(INPUTS.length, 10);
  for (const [platform, title, text] of INPUTS) {
    assert.equal(jarvisRead.matchText(platform, title, text), matchText(platform, title, text), `${title}|${text}`);
  }
});

test('the extension reads the same post id as the app', () => {
  for (const url of [
    'https://www.reddit.com/r/windows/comments/1ABC2D/i_made_a_lid_tool/',
    'https://old.reddit.com/r/windows/comments/1abc2d/x/',
    'https://x.com/someone/status/1800000000000000001',
    'https://news.ycombinator.com/item?id=101',
  ]) {
    const link = parsePostUrl(url);
    assert.equal(jarvisRead.key(url), `${link.platform}:${link.externalId}`);
  }
});

test('only known or awaited posts are picked to send', () => {
  const tweet = (id, text) => item(`https://x.com/a/status/${id}`, '', text, 1, null, null);
  const watch = {
    known: ['hn:101'],
    pending: [
      { platform: 'x', match: 'shut the lid keep working' },
      { platform: 'x', match: 'short one' },
      { platform: 'reddit', match: 'i made a lid tool' },
    ],
  };
  const known = item('https://news.ycombinator.com/item?id=101', 'Anything', '', 1, 1, null);
  const items = [
    known,
    item('https://news.ycombinator.com/item?id=999', 'I made a lid tool', '', 1, 1, null),
    tweet(1, 'Shut the lid, keep working. And more'),
    tweet(2, 'I said shut the lid keep working'),
    tweet(3, 'Short one'),
    tweet(4, 'Short one, but longer'),
    item('https://www.reddit.com/r/a/comments/abc/x/', 'I made a lid tool', '', 1, 1, null),
    item('https://www.reddit.com/r/a/comments/def/x/', 'I made a lid tool today', '', 1, 1, null),
  ];
  assert.deepEqual(jarvisRead.wanted(items, watch), [known, items[2], items[4], items[6]]);
});
