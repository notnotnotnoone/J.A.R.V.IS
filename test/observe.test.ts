import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { createApp } from '../server/http.ts';
import { matchText, observe, watchList, type Seen } from '../server/observe.ts';
import { Store } from '../server/store.ts';
import type { Config, Platform, Post } from '../server/types.ts';
import { listen } from './listen.ts';

const HOUR = 60 * 60 * 1000;

function setup() {
  const clock = { at: 1_000_000_000 };
  const store = new Store(':memory:', () => clock.at);
  const repo = store.addRepo({ name: 'lid', path: '/code/lid', summary: '', remoteUrl: null, media: [] });
  let campaigns = 0;

  /** A post that the agent has finished, not yet opened. */
  const ready = (platform: Platform, title: string, body = ''): Post => {
    const [pitched] = store.addPitches(repo.id, [
      { name: `Campaign ${++campaigns}`, gist: 'g', evidence: 'e', platforms: [platform] },
    ]);
    const [post] = store.listPosts(store.keepCampaign(pitched.id).id);
    return store.markReady(post.id, { title, body, note: null });
  };
  const opened = (platform: Platform, title: string, body = ''): Post =>
    store.markOpened(ready(platform, title, body).id);
  const see = (...items: Seen[]) => observe(store, items, clock.at);
  const status = (post: Post) => store.getPost(post.id)!.status;
  return { store, clock, ready, opened, see, status };
}

const seen = (url: string, fields: Partial<Seen> = {}): Seen =>
  ({ url, title: '', text: '', score: null, comments: null, views: null, ...fields });

const redditUrl = 'https://www.reddit.com/r/windows/comments/1abc2d/i_made_a_lid_tool/';
const title = 'I made a lid tool';

test('match text drops links, punctuation and, for X, everything after 60 characters', () => {
  assert.equal(matchText('hn', 'Show HN: Lid — v2!', 'body'), 'show hn lid v2');
  assert.equal(matchText('x', 'title', 'Go: https://a.dev/x t.co/Ab1 github.com/o/repo-na… now.'), 'go now');
  assert.equal(matchText('x', '', 'abcde '.repeat(20)), 'abcde '.repeat(10).trim());
});

test('a known post gets a new stat with source extension', () => {
  const { store, opened, see } = setup();
  const post = opened('reddit', title);
  store.markPosted(post.id, { url: 'https://www.reddit.com/comments/1abc2d', externalId: '1abc2d' });
  assert.deepEqual(see(seen(redditUrl, { score: 5, comments: 2 })), { caught: 0, updated: 1 });
  const { takenAt, ...stat } = store.latestStat(post.id)!;
  assert.deepEqual(stat, { postId: post.id, score: 5, comments: 2, views: null, source: 'extension' });
});

test('a ready post opened in the last 24 hours is caught by its title and marked posted', () => {
  const { store, clock, opened, see } = setup();
  const post = opened('reddit', title);
  clock.at += 23 * HOUR;
  assert.deepEqual(see(seen(redditUrl, { title: 'i made a LID tool.', score: 1 })), { caught: 1, updated: 0 });
  const after = store.getPost(post.id)!;
  assert.equal(after.status, 'posted');
  assert.equal(after.url, 'https://www.reddit.com/comments/1abc2d');
  assert.equal(after.externalId, '1abc2d');
  assert.equal(store.latestStat(post.id)!.score, 1);
});

test('a post opened more than 24 hours ago is not caught', () => {
  const { clock, opened, see, status } = setup();
  const post = opened('reddit', title);
  clock.at += 25 * HOUR;
  assert.deepEqual(see(seen(redditUrl, { title })), { caught: 0, updated: 0 });
  assert.equal(status(post), 'ready');
});

test('a title must match as a whole, not only at the start', () => {
  const { opened, see, status } = setup();
  const post = opened('hn', 'Keep working with the lid shut');
  see(seen('https://news.ycombinator.com/item?id=5', { title: 'Keep working with the lid shut, part two' }));
  assert.equal(status(post), 'ready');
});

test('an X post is caught when the text starts the same, even if X shortened the link', () => {
  const { opened, see, status } = setup();
  const post = opened('x', '', 'Shut the lid and keep working https://github.com/someone/lid-tool');
  const text = 'Shut the lid and keep working github.com/someone/lid-t… (edited)';
  assert.deepEqual(see(seen('https://x.com/someone/status/77?s=20', { text })), { caught: 1, updated: 0 });
  assert.equal(status(post), 'posted');
});

test('X text is never matched in the middle, and a very short one only exactly', () => {
  const { opened, see, status } = setup();
  const long = opened('x', '', 'Shut the lid and keep working');
  const short = opened('x', '', 'Lid tool');
  see(
    seen('https://x.com/a/status/1', { text: 'Why you should shut the lid and keep working' }),
    seen('https://x.com/a/status/2', { text: 'Lid tool is broken again' }),
  );
  assert.equal(status(long), 'ready');
  assert.equal(status(short), 'ready');
  see(seen('https://x.com/a/status/3', { text: 'Lid tool!' }));
  assert.equal(status(short), 'posted');
});

test('a ready post that was never opened is not caught', () => {
  const { store, ready, see, status, clock } = setup();
  const post = ready('reddit', title);
  assert.deepEqual(see(seen(redditUrl, { title })), { caught: 0, updated: 0 });
  assert.equal(status(post), 'ready');
  assert.deepEqual(watchList(store, clock.at), { known: [], pending: [] });
});

test('the same post seen twice is caught once and updated once', () => {
  const { opened, see } = setup();
  opened('reddit', title);
  const item = seen(redditUrl, { title, score: 1 });
  assert.deepEqual(see(item), { caught: 1, updated: 0 });
  assert.deepEqual(see(item), { caught: 0, updated: 1 });
});

test('two pending posts with the same text catch one post each, oldest opened first', () => {
  const { store, clock, ready, see } = setup();
  const first = ready('reddit', title);
  const second = ready('reddit', title);
  store.markOpened(second.id);
  clock.at += 1000;
  store.markOpened(first.id);
  assert.deepEqual(see(seen('https://redd.it/aaa', { title })), { caught: 1, updated: 0 });
  assert.equal(store.getPost(second.id)!.externalId, 'aaa');
  assert.equal(store.getPost(first.id)!.status, 'ready');
  assert.deepEqual(see(seen('https://redd.it/bbb', { title })), { caught: 1, updated: 0 });
  assert.equal(store.getPost(first.id)!.externalId, 'bbb');
});

test('a share link and a normal link are the same post', () => {
  const { opened, see } = setup();
  opened('reddit', title);
  assert.deepEqual(
    see(seen('https://redd.it/1abc2d', { title }), seen(redditUrl, { title, score: 3 })),
    { caught: 1, updated: 1 },
  );
});

test('an empty match text never matches', () => {
  const { store, clock, opened, see, status } = setup();
  const post = opened('x', '', 'https://github.com/someone/lid');
  assert.deepEqual(see(seen('https://x.com/a/status/1', { text: '🚀' })), { caught: 0, updated: 0 });
  assert.equal(status(post), 'ready');
  assert.deepEqual(watchList(store, clock.at).pending, []);
});

test('items with all three numbers null add no stat', () => {
  const { store, opened, see } = setup();
  const post = opened('reddit', title);
  assert.deepEqual(see(seen(redditUrl, { title })), { caught: 1, updated: 0 });
  assert.deepEqual(see(seen(redditUrl, { title })), { caught: 0, updated: 0 });
  assert.equal(store.latestStat(post.id), null);
});

test('the watch list names posted posts and awaited ones', () => {
  const { store, clock, opened } = setup();
  const posted = opened('hn', 'Old one');
  store.markPosted(posted.id, { url: 'https://news.ycombinator.com/item?id=9', externalId: '9' });
  opened('x', '', 'Shut the lid https://a.dev/x');
  assert.deepEqual(watchList(store, clock.at), {
    known: ['hn:9'], pending: [{ platform: 'x', match: 'shut the lid' }],
  });
});

async function serve(t: TestContext) {
  const env = setup();
  env.clock.at = Date.now(); // The routes use the real time.
  const config: Config = {
    port: 0, dataDir: '', claudeModel: null, cooldownHours: { hn: 72, reddit: 168, x: 12 },
    staleHours: 48, humanizer: { command: null, url: null, tinker: null },
  };
  const server = createApp({ store: env.store, config, root: process.cwd(), onJob: () => {} });
  await listen(server);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (body: unknown) => {
    const response = await fetch(`${base}/api/observe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'chrome-extension://abc' },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };
  return { ...env, base, post };
}

test('the routes give the watch list and count what was observed', async (t) => {
  const { base, post, opened, status } = await serve(t);
  const waiting = opened('reddit', title);
  const watch = await fetch(`${base}/api/watch`);
  assert.deepEqual(await watch.json(), { known: [], pending: [{ platform: 'reddit', match: 'i made a lid tool' }] });
  const reply = await post({ items: [seen(redditUrl, { title, score: 2 })] });
  assert.deepEqual(reply, { status: 200, data: { caught: 1, updated: 0 } });
  assert.equal(status(waiting), 'posted');
});

test('a bad item is ignored and the rest of the batch counts', async (t) => {
  const { post, opened } = await serve(t);
  opened('reddit', title);
  const good = seen(redditUrl, { title, score: 2 });
  const reply = await post({ items: [
    null, 7, 'x', {}, { ...good, score: -1 }, { ...good, score: 1.5 }, { ...good, comments: '3' },
    { ...good, url: 'https://example.com/' }, { ...good, title: 'a'.repeat(2000) }, good,
  ] });
  assert.deepEqual(reply, { status: 200, data: { caught: 1, updated: 0 } });
});

test('more than 100 items, or no list, is refused', async (t) => {
  const { post } = await serve(t);
  assert.equal((await post({ items: Array(101).fill(seen(redditUrl)) })).status, 400);
  assert.equal((await post({})).status, 400);
});

test('the same title in another subreddit is not caught', () => {
  const { store, opened, see, status } = setup();
  const post = store.editPost(opened('reddit', title).id, { subreddit: 'r/Windows' });
  see(seen('https://www.reddit.com/r/linux/comments/9zzz9/x/', { title }));
  assert.equal(status(post), 'ready');
  see(seen(redditUrl, { title }));
  assert.equal(store.getPost(post.id)!.externalId, '1abc2d');
});

test('a number the page leaves out keeps its last value', () => {
  const { store, opened, see } = setup();
  const post = opened('x', '', 'Shut the lid and keep working');
  const url = 'https://x.com/me/status/1800000000000000001';
  see(seen(url, { text: 'Shut the lid and keep working', score: 2, comments: 0, views: 90 }));
  see(seen(url, { score: 3, comments: 1 }));
  const stat = store.latestStat(post.id)!;
  assert.deepEqual([stat.score, stat.comments, stat.views], [3, 1, 90]);
});
