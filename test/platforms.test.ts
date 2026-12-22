import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PLATFORM_NAMES, clipboardText, compareToAverage, cooldownUntil, parsePostUrl,
  staleSince, submitLink,
} from '../server/platforms.ts';
import type { Platform, Post, Stat } from '../server/types.ts';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 0, 15, 12);

const HOURS: Record<Platform, number> = { reddit: 168, hn: 72, x: 12 };

const post = (fields: Partial<Post> = {}): Post => ({
  id: 1, campaignId: 1, platform: 'hn', status: 'posted', title: '', body: '', subreddit: null,
  agentTitle: '', agentBody: '', note: null, facts: [], replies: [], url: null, externalId: null,
  openedAt: null, postedAt: NOW - 2 * DAY, createdAt: NOW - 3 * DAY, ...fields,
});

const stat = (postId: number, fields: Partial<Stat> = {}): Stat => ({
  postId, takenAt: NOW - HOUR, score: null, comments: null, views: null, source: 'extension',
  ...fields,
});

function statsOf(stats: Stat[]): (id: number) => Stat | null {
  const byPost = new Map(stats.map((item) => [item.postId, item]));
  return (id) => byPost.get(id) ?? null;
}

const REDDIT_POST = {
  platform: 'reddit', externalId: '1abc2d',
  url: 'https://www.reddit.com/comments/1abc2d', handle: null,
} as const;

const X_POST = {
  platform: 'x', externalId: '1800000000000000001',
  url: 'https://x.com/someone/status/1800000000000000001', handle: 'someone',
} as const;

const HN_POST = {
  platform: 'hn', externalId: '8863',
  url: 'https://news.ycombinator.com/item?id=8863', handle: null,
} as const;

test('platform names match the display names', () => {
  assert.deepEqual(PLATFORM_NAMES, { reddit: 'Reddit', hn: 'HN', x: 'X' });
});

test('HN submit links carry the repo URL and title', () => {
  const repoUrl = 'https://github.com/a/b';
  const title = 'Show HN: clamshell';
  const link = submitLink({ platform: 'hn', title, body: '', subreddit: null }, repoUrl);
  const url = new URL(link);
  assert.equal(url.origin + url.pathname, 'https://news.ycombinator.com/submitlink');
  assert.equal(url.searchParams.get('u'), repoUrl);
  assert.equal(url.searchParams.get('t'), title);
  assert.equal(
    link,
    'https://news.ycombinator.com/submitlink?u=https%3A%2F%2Fgithub.com%2Fa%2Fb&t=Show%20HN%3A%20clamshell',
  );
});

test('HN submit links leave out the repo URL when it is null', () => {
  const link = submitLink({ platform: 'hn', title: 'Show HN: clamshell', body: '', subreddit: null }, null);
  const url = new URL(link);
  assert.equal(url.searchParams.get('u'), null);
  assert.equal(url.searchParams.get('t'), 'Show HN: clamshell');
  assert.equal(link, 'https://news.ycombinator.com/submitlink?t=Show%20HN%3A%20clamshell');
});

test('Reddit submit links use the subreddit and a text post', () => {
  const link = submitLink(
    { platform: 'reddit', title: 'My title', body: 'My body', subreddit: 'SideProject' },
    null,
  );
  const url = new URL(link);
  assert.equal(url.origin + url.pathname, 'https://www.reddit.com/r/SideProject/submit');
  assert.equal(url.searchParams.get('type'), 'TEXT');
  assert.equal(url.searchParams.get('title'), 'My title');
  assert.equal(url.searchParams.get('text'), 'My body');
  assert.equal(
    link,
    'https://www.reddit.com/r/SideProject/submit?type=TEXT&title=My%20title&text=My%20body',
  );
});

test('Reddit submit links drop a leading r/ or /r/ from the subreddit', () => {
  for (const subreddit of ['r/SideProject', '/r/SideProject']) {
    const link = submitLink({ platform: 'reddit', title: 'T', body: 'B', subreddit }, null);
    assert.ok(link.startsWith('https://www.reddit.com/r/SideProject/submit?'), subreddit);
  }
});

test('Reddit submit links without a subreddit go to reddit.com/submit', () => {
  const link = submitLink({ platform: 'reddit', title: 'T', body: 'B', subreddit: null }, null);
  const url = new URL(link);
  assert.equal(url.origin + url.pathname, 'https://www.reddit.com/submit');
  assert.equal(url.searchParams.get('type'), 'TEXT');
  assert.equal(url.searchParams.get('title'), 'T');
  assert.equal(url.searchParams.get('text'), 'B');
});

test('X submit links carry the body as text', () => {
  const link = submitLink({ platform: 'x', title: 'Ignored title', body: 'Hello X', subreddit: null }, null);
  assert.equal(link, 'https://x.com/intent/post?text=Hello%20X');
});

test('text with &, #, a newline and é survives URL decoding unchanged', () => {
  const text = 'A & B #1\né';
  const repoUrl = 'https://github.com/a/b?x=1&y=2#readme';
  const hn = new URL(submitLink({ platform: 'hn', title: text, body: '', subreddit: null }, repoUrl)).searchParams;
  assert.equal(hn.get('u'), repoUrl);
  assert.equal(hn.get('t'), text);
  const reddit = new URL(submitLink({ platform: 'reddit', title: text, body: text, subreddit: 'x' }, null)).searchParams;
  assert.equal(reddit.get('title'), text);
  assert.equal(reddit.get('text'), text);
  const x = new URL(submitLink({ platform: 'x', title: '', body: text, subreddit: null }, null)).searchParams;
  assert.equal(x.get('text'), text);
});

test('clipboard text is the body for every platform', () => {
  const body = 'First line\nSecond line';
  for (const platform of ['reddit', 'hn', 'x'] as const) {
    assert.equal(clipboardText({ platform, body }), body);
  }
});

test('parses Reddit post links to the same post', () => {
  assert.deepEqual(
    parsePostUrl('https://www.reddit.com/r/SideProject/comments/1abc2d/some_title/?utm_source=share'),
    REDDIT_POST,
  );
  assert.deepEqual(parsePostUrl('https://old.reddit.com/r/x/comments/1abc2d/t/'), REDDIT_POST);
  assert.deepEqual(parsePostUrl('https://redd.it/1abc2d'), REDDIT_POST);
});

test('parses X post links with a string id and handle', () => {
  assert.deepEqual(parsePostUrl('https://x.com/someone/status/1800000000000000001?s=20'), X_POST);
  for (const host of ['twitter.com', 'mobile.twitter.com']) {
    assert.deepEqual(parsePostUrl(`https://${host}/someone/status/1800000000000000001?s=20`), X_POST);
  }
  assert.equal(typeof parsePostUrl(X_POST.url)?.externalId, 'string');
});

test('parses HN item links', () => {
  assert.deepEqual(parsePostUrl('https://news.ycombinator.com/item?id=8863'), HN_POST);
});

test('accepts surrounding spaces and a missing https://', () => {
  assert.deepEqual(parsePostUrl('  redd.it/1abc2d  '), REDDIT_POST);
  assert.deepEqual(parsePostUrl(' x.com/someone/status/1800000000000000001?s=20 '), X_POST);
  assert.deepEqual(parsePostUrl('news.ycombinator.com/item?id=8863'), HN_POST);
});

test('canonical links parse back to the same post', () => {
  for (const expected of [REDDIT_POST, X_POST, HN_POST]) {
    assert.deepEqual(parsePostUrl(expected.url), expected);
  }
});

test('rejects links that are not post links', () => {
  for (const link of [
    'https://reddit.com/r/SideProject',
    'https://news.ycombinator.com/newest',
    'https://evil.com/x.com/a/status/1',
    'not a url',
    '',
    '   ',
    'https://x.com/someone/status/',
    'https://x.com.evil.com/someone/status/1',
    'https://notreddit.com/r/x/comments/1abc2d',
    'https://news.ycombinator.com/item?id=abc',
    'https://evil.com/?url=https://x.com/someone/status/1',
  ]) {
    assert.equal(parsePostUrl(link), null, link);
  }
});

test('an HN cooldown is 72 hours after the latest posted HN post', () => {
  const candidate = post({ id: 1, platform: 'hn', status: 'ready', postedAt: null });
  const recent = post({ id: 2, platform: 'hn', postedAt: NOW - 71 * HOUR });
  assert.equal(cooldownUntil(candidate, [candidate, recent], HOURS, NOW), NOW + HOUR);
});

test('an HN cooldown ends once 72 hours have passed', () => {
  const candidate = post({ id: 1, platform: 'hn', status: 'ready', postedAt: null });
  const old = post({ id: 2, platform: 'hn', postedAt: NOW - 73 * HOUR });
  assert.equal(cooldownUntil(candidate, [candidate, old], HOURS, NOW), null);
  const edge = post({ id: 2, platform: 'hn', postedAt: NOW - 72 * HOUR });
  assert.equal(cooldownUntil(candidate, [candidate, edge], HOURS, NOW), null);
});

test('Reddit cooldowns only count the same subreddit, ignoring case and r/', () => {
  const candidate = post({
    id: 1, platform: 'reddit', status: 'ready', postedAt: null, subreddit: 'SideProject',
  });
  const other = post({ id: 2, platform: 'reddit', postedAt: NOW - HOUR, subreddit: 'MachineLearning' });
  assert.equal(cooldownUntil(candidate, [candidate, other], HOURS, NOW), null);

  for (const subreddit of ['sideproject', 'r/SideProject', '/r/SideProject']) {
    const same = post({ id: 2, platform: 'reddit', postedAt: NOW - HOUR, subreddit });
    assert.equal(cooldownUntil(candidate, [candidate, same], HOURS, NOW), NOW + 167 * HOUR, subreddit);
  }
});

test('cooldowns ignore the post itself, unposted posts and other platforms', () => {
  const candidate = post({ id: 1, platform: 'hn', status: 'ready', postedAt: null });
  const itself = { ...candidate, status: 'posted' as const, postedAt: NOW - HOUR };
  const drafting = post({ id: 2, platform: 'hn', status: 'drafting', postedAt: NOW - HOUR });
  const ready = post({ id: 3, platform: 'hn', status: 'ready', postedAt: NOW - HOUR });
  const otherPlatform = post({ id: 4, platform: 'x', postedAt: NOW - HOUR });
  assert.equal(cooldownUntil(candidate, [itself, drafting, ready, otherPlatform], HOURS, NOW), null);
});

test('a cooldown uses the latest posted time and the platform hours', () => {
  const candidate = post({ id: 1, platform: 'x', status: 'ready', postedAt: null });
  const older = post({ id: 2, platform: 'x', postedAt: NOW - 20 * HOUR });
  const newer = post({ id: 3, platform: 'x', postedAt: NOW - 11 * HOUR });
  assert.equal(cooldownUntil(candidate, [candidate, older, newer], HOURS, NOW), NOW + HOUR);
  const gone = post({ id: 4, platform: 'x', postedAt: NOW - 13 * HOUR });
  assert.equal(cooldownUntil(candidate, [candidate, gone], HOURS, NOW), null);
});

test('compareToAverage never compares X views with likes', () => {
  const [seen, plain, other] = [1, 2, 3].map((id) => post({ id, platform: 'x' }));
  const all = [seen, plain, other];
  const stats = statsOf([
    stat(1, { views: 5000, score: 40 }), stat(2, { score: 40 }), stat(3, { views: 2500, score: 10 }),
  ]);
  assert.equal(compareToAverage(seen, all, stats), 2);
  assert.equal(compareToAverage(plain, all, stats), 1.6);
  assert.equal(compareToAverage(seen, [seen, plain], stats), 1);
  assert.equal(compareToAverage(seen, [seen, plain], statsOf([stat(1, { views: 9 }), stat(2, { score: 4 })])), null);
});

test('compareToAverage ignores views outside X', () => {
  const [a, b] = [1, 2].map((id) => post({ id, platform: 'reddit' }));
  assert.equal(compareToAverage(a, [a, b], statsOf([stat(1, { views: 9 }), stat(2, { views: 3 })])), null);
});

test('compareToAverage divides this post by the mean of other posted posts', () => {
  const target = post({ id: 1, platform: 'reddit' });
  const all = [target, post({ id: 2, platform: 'reddit' }), post({ id: 3, platform: 'reddit' })];
  const stats = statsOf([stat(1, { score: 30 }), stat(2, { score: 10 }), stat(3, { score: 20 })]);
  assert.equal(compareToAverage(target, all, stats), 2);
});

test('compareToAverage uses X views and rounds to one decimal', () => {
  const target = post({ id: 1, platform: 'x' });
  const all = [target, post({ id: 2, platform: 'x' }), post({ id: 3, platform: 'x' })];
  const stats = statsOf([
    stat(1, { views: 30, score: 1 }),
    stat(2, { views: 10, score: 999 }),
    stat(3, { views: 20, score: 999 }),
  ]);
  assert.equal(compareToAverage(target, all, stats), 2);

  const hn = post({ id: 4, platform: 'hn' });
  const hnAll = [hn, post({ id: 5, platform: 'hn' })];
  assert.equal(compareToAverage(hn, hnAll, statsOf([stat(4, { score: 10 }), stat(5, { score: 3 })])), 3.3);
});

test('compareToAverage leaves out posts without a metric, unposted posts and other platforms', () => {
  const target = post({ id: 1, platform: 'reddit' });
  const all = [
    target,
    post({ id: 2, platform: 'reddit' }),
    post({ id: 3, platform: 'reddit' }),
    post({ id: 4, platform: 'reddit' }),
    post({ id: 5, platform: 'reddit', status: 'drafting' }),
    post({ id: 6, platform: 'hn' }),
  ];
  const stats = statsOf([
    stat(1, { score: 30 }),
    stat(2, { score: 10 }),
    stat(3, { score: 20 }),
    stat(5, { score: 1000 }),
    stat(6, { score: 1000 }),
  ]);
  assert.equal(compareToAverage(target, all, stats), 2);
});

test('compareToAverage is null without others, without its own metric, or with a zero mean', () => {
  const target = post({ id: 1, platform: 'x' });
  const other = post({ id: 2, platform: 'x' });
  assert.equal(compareToAverage(target, [target], statsOf([stat(1, { views: 10 })])), null);
  assert.equal(
    compareToAverage(target, [target, other], statsOf([
      stat(1, { views: 10 }), stat(2, { views: null, score: null }),
    ])),
    null,
  );
  assert.equal(compareToAverage(target, [target, other], statsOf([stat(2, { views: 10 })])), null);
  assert.equal(
    compareToAverage(target, [target, other], statsOf([stat(1, { views: 10 }), stat(2, { views: 0 })])),
    null,
  );
  assert.equal(
    compareToAverage(target, [target, other], statsOf([stat(1, { views: 0 }), stat(2, { views: 10 })])),
    0,
  );
});

test('HN stats are never stale', () => {
  const old = post({ id: 1, platform: 'hn', postedAt: NOW - 5 * DAY });
  assert.equal(staleSince('hn', [old], () => null, 48, NOW), null);
  assert.equal(staleSince('hn', [old], () => stat(1, { takenAt: NOW - 5 * DAY }), 48, NOW), null);
});

test('staleSince returns the time of the oldest missing data once it is stale', () => {
  const fresh = post({ id: 1, platform: 'reddit', postedAt: NOW - 10 * DAY });
  const missing = post({ id: 2, platform: 'reddit', postedAt: NOW - 4 * DAY });
  const stats = statsOf([stat(1, { takenAt: NOW - DAY })]);
  assert.equal(staleSince('reddit', [fresh, missing], stats, 48, NOW), NOW - 4 * DAY);
});

test('staleSince uses the latest stat time when a post has a stat', () => {
  const first = post({ id: 1, platform: 'x', postedAt: NOW - 10 * DAY });
  const second = post({ id: 2, platform: 'x', postedAt: NOW - 5 * DAY });
  const stats = statsOf([
    stat(1, { takenAt: NOW - DAY, views: 10 }),
    stat(2, { takenAt: NOW - 3 * DAY, views: 20 }),
  ]);
  assert.equal(staleSince('x', [first, second], stats, 48, NOW), NOW - 3 * DAY);
});

test('staleSince is null until the oldest data is more than staleHours old', () => {
  assert.equal(staleSince('reddit', [], () => null, 48, NOW), null);
  const exactly = post({ id: 1, platform: 'reddit', postedAt: NOW - 2 * DAY });
  assert.equal(staleSince('reddit', [exactly], () => null, 48, NOW), null);
  const justOver = post({ id: 1, platform: 'reddit', postedAt: NOW - 2 * DAY - 1 });
  assert.equal(staleSince('reddit', [justOver], () => null, 48, NOW), justOver.postedAt);
  const oldButFreshStat = post({ id: 2, platform: 'reddit', postedAt: NOW - 5 * DAY });
  const stats = statsOf([stat(2, { takenAt: NOW - HOUR })]);
  assert.equal(staleSince('reddit', [oldButFreshStat], stats, 48, NOW), null);
});

test('staleSince only looks at posted posts under 30 days old on the same platform', () => {
  const thirty = post({ id: 1, platform: 'reddit', postedAt: NOW - 30 * DAY });
  assert.equal(staleSince('reddit', [thirty], () => null, 48, NOW), null);
  const twentyNine = post({ id: 2, platform: 'reddit', postedAt: NOW - 29 * DAY });
  assert.equal(staleSince('reddit', [twentyNine], () => null, 48, NOW), twentyNine.postedAt);
  const unposted = post({ id: 3, platform: 'reddit', status: 'drafting', postedAt: NOW - 5 * DAY });
  assert.equal(staleSince('reddit', [unposted], () => null, 48, NOW), null);
  const otherPlatform = post({ id: 4, platform: 'x', postedAt: NOW - 5 * DAY });
  assert.equal(staleSince('reddit', [otherPlatform], () => null, 48, NOW), null);
});

test('parses X links that do not name the author', () => {
  for (const link of ['https://x.com/i/status/18', 'https://x.com/i/web/status/18']) {
    assert.deepEqual(parsePostUrl(link), {
      platform: 'x', externalId: '18', url: 'https://x.com/i/status/18', handle: null,
    }, link);
  }
});

test('parses Reddit profile posts, new Reddit and ids in capitals', () => {
  for (const link of [
    'https://www.reddit.com/user/someone/comments/1abc2d/title/',
    'https://www.reddit.com/u/someone/comments/1abc2d',
    'https://new.reddit.com/r/x/comments/1ABC2D/title/',
  ]) {
    assert.deepEqual(parsePostUrl(link), REDDIT_POST, link);
  }
});

test('a subreddit with a trailing slash is the same subreddit', () => {
  assert.match(submitLink({ platform: 'reddit', title: '', body: '', subreddit: 'r/SideProject/' }, null),
    /reddit\.com\/r\/SideProject\/submit/);
  const other = post({ id: 2, platform: 'reddit', subreddit: 'SideProject', postedAt: NOW - HOUR });
  assert.equal(cooldownUntil(post({ platform: 'reddit', subreddit: 'r/SideProject/' }), [other], HOURS, NOW),
    NOW + 167 * HOUR);
});

test('Reddit posts without a subreddit share one cooldown', () => {
  const other = post({ id: 2, platform: 'reddit', postedAt: NOW - HOUR });
  assert.equal(cooldownUntil(post({ platform: 'reddit' }), [other], HOURS, NOW), NOW + 167 * HOUR);
  assert.equal(cooldownUntil(post({ platform: 'reddit', subreddit: 'node' }), [other], HOURS, NOW), null);
});
