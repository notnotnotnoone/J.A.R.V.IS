import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildState } from '../server/state.ts';
import { Store } from '../server/store.ts';
import type { Config, Pitch, Platform } from '../server/types.ts';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const config: Config = {
  port: 4747,
  dataDir: 'data',
  claudeModel: null,
  cooldownHours: { hn: 72, reddit: 168, x: 12 },
  staleHours: 48,
  humanizer: { command: null, url: null, tinker: null },
};

const pitch = (name: string, platforms: Platform[] = ['hn']): Pitch => ({
  name, gist: `${name} gist`, evidence: 'README.md', platforms,
});

function setup() {
  const clock = { at: 100 * DAY };
  const store = new Store(':memory:', () => clock.at);
  const repo = store.addRepo({
    name: 'clamshell', path: '/code/clamshell', summary: 'Shut the lid', remoteUrl: null, media: ['demo.gif'],
  });
  const build = () => buildState(store, config, ['plain'], clock.at);
  return { store, clock, repo, build };
}

function keep(store: Store, repoId: number, name: string, platforms: Platform[] = ['hn']) {
  const [pitched] = store.addPitches(repoId, [pitch(name, platforms)]);
  const campaign = store.keepCampaign(pitched.id);
  return { campaign, posts: store.listPosts(campaign.id) };
}

const ready = (store: Store, id: number) => store.markReady(id, { title: 'T', body: 'B', note: null });

const posted = (store: Store, id: number, externalId: string, url: string) =>
  store.markPosted(id, { url, externalId });

test('kept campaigns and pitches are split, and rejected ones are left out', () => {
  const { store, repo, build } = setup();
  const { campaign } = keep(store, repo.id, 'Launch', ['hn', 'x']);
  const [open, no] = store.addPitches(repo.id, [pitch('Battery'), pitch('Nope')]);
  store.rejectCampaign(no.id, 'dull');

  const [view] = build().repos;
  assert.deepEqual(view.campaigns.map((c) => [c.id, c.label, c.name, c.posts.map((p) => p.platform)]), [
    [campaign.id, 'C1', 'Launch', ['hn', 'x']],
  ]);
  assert.deepEqual(view.pitches, [
    { id: open.id, name: 'Battery', gist: 'Battery gist', evidence: 'README.md', kind: 'text', platforms: ['hn'] },
  ]);
});

test('posts carry their latest numbers, comparison and cooldown', () => {
  const { store, clock, repo, build } = setup();
  const [first] = keep(store, repo.id, 'One', ['x']).posts;
  const [second] = keep(store, repo.id, 'Two', ['x']).posts;
  const [third] = keep(store, repo.id, 'Three', ['x']).posts;
  posted(store, first.id, '1', 'https://x.com/dan/status/1');
  posted(store, second.id, '2', 'https://x.com/dan/status/2');
  store.addStat({ postId: first.id, score: 5, comments: 1, views: 300, source: 'extension' });
  store.addStat({ postId: second.id, score: 2, comments: 0, views: 100, source: 'extension' });

  const views = build().repos[0].campaigns.map((c) => c.posts[0]);
  assert.deepEqual(
    views.map((p) => [p.id, p.score, p.comments, p.views, p.vsAverage, p.cooldownUntil]),
    [
      [first.id, 5, 1, 300, 3, null],
      [second.id, 2, 0, 100, 0.3, null],
      [third.id, null, null, null, null, clock.at + 12 * HOUR],
    ],
  );
});

test('the first agent is Claude, idle with no job', () => {
  const { build } = setup();
  assert.deepEqual(build().agents, [{ name: 'Claude', status: 'idle', doing: null, lastSeen: null }]);
});

test('Claude shows what it is doing', () => {
  const { store, repo, build } = setup();
  const { campaign } = keep(store, repo.id, 'Launch');
  const draft = store.enqueueJob('draft', repo.id, campaign.id);
  assert.equal(build().agents[0].status, 'idle');

  store.setJob(draft.id, { status: 'running' });
  assert.partialDeepStrictEqual(build().agents[0], { status: 'working', doing: 'drafting clamshell C1' });

  store.setJob(draft.id, { status: 'done' });
  store.setJob(store.enqueueJob('pitch', repo.id, null).id, { status: 'running' });
  assert.partialDeepStrictEqual(build().agents[0], { status: 'working', doing: 'pitching clamshell' });
});

test('other MCP clients show as seen', () => {
  const { store, clock, build } = setup();
  store.touchAgent('Claude');
  store.touchAgent('codex');
  assert.deepEqual(build().agents, [
    { name: 'Claude', status: 'idle', doing: null, lastSeen: clock.at },
    { name: 'codex', status: 'seen', doing: null, lastSeen: clock.at },
  ]);
});

test('a repo shows its active job before a failed one', () => {
  const { store, repo, build } = setup();
  const { campaign } = keep(store, repo.id, 'Launch');
  assert.equal(build().repos[0].job, null);

  const pitching = store.enqueueJob('pitch', repo.id, null);
  store.setJob(pitching.id, { status: 'failed', error: 'No quota' });
  assert.deepEqual(build().repos[0].job, { kind: 'pitch', status: 'failed', error: 'No quota', campaignId: null });

  store.enqueueJob('draft', repo.id, campaign.id);
  assert.deepEqual(build().repos[0].job, { kind: 'draft', status: 'queued', error: null, campaignId: campaign.id });
});

test('today lists ready posts, then pitches, then stale stats, then failed jobs', () => {
  const { store, clock, repo, build } = setup();
  const [live] = keep(store, repo.id, 'Old', ['reddit']).posts;
  posted(store, live.id, 'abc', 'https://www.reddit.com/comments/abc');
  clock.at += 3 * DAY + HOUR;
  const [hn] = keep(store, repo.id, 'New', ['hn']).posts;
  ready(store, hn.id);
  store.addPitches(repo.id, Array.from({ length: 8 }, (_, i) => pitch(`Idea ${i}`)));
  const failed = store.enqueueJob('draft', repo.id, keep(store, repo.id, 'Stuck').campaign.id);
  store.setJob(failed.id, { status: 'failed', error: 'boom' });
  const failedPitch = store.enqueueJob('pitch', repo.id, null);
  store.setJob(failedPitch.id, { status: 'failed', error: 'boom' });

  assert.deepEqual(build().today, [
    { id: `post:${hn.id}`, kind: 'post', text: 'Post clamshell C2 to HN', meta: 'ready', target: { type: 'post', id: hn.id } },
    { id: `pitches:${repo.id}`, kind: 'pitches', text: 'Pick campaigns for clamshell', meta: '8 pitches', target: { type: 'repo', id: repo.id } },
    { id: 'stale:reddit', kind: 'stale', text: 'Open Reddit and scroll until it syncs', meta: '3 days old', target: { type: 'platform', id: 'reddit' } },
    { id: `failed:${failedPitch.id}`, kind: 'failed', text: 'Pitching failed for clamshell', meta: 'failed', target: { type: 'repo', id: repo.id } },
    { id: `failed:${failed.id}`, kind: 'failed', text: 'Drafting failed for clamshell', meta: 'failed', target: { type: 'repo', id: repo.id } },
  ]);
});

test('one pitch is counted in the singular', () => {
  const { store, repo, build } = setup();
  store.addPitches(repo.id, [pitch('Idea')]);
  assert.equal(build().today[0].meta, '1 pitch');
});

test('a ready post on cooldown is not in today', () => {
  const { store, repo, build } = setup();
  const [first] = keep(store, repo.id, 'One', ['hn']).posts;
  const [second] = keep(store, repo.id, 'Two', ['hn']).posts;
  ready(store, second.id);
  assert.equal(build().today.length, 1);
  posted(store, first.id, '1', 'https://news.ycombinator.com/item?id=1');
  assert.deepEqual(build().today, []);
});

test('a failed job disappears once the same job succeeds', () => {
  const { store, repo, build } = setup();
  store.setJob(store.enqueueJob('pitch', repo.id, null).id, { status: 'failed', error: 'boom' });
  assert.equal(build().today.length, 1);

  const retry = store.enqueueJob('pitch', repo.id, null);
  assert.deepEqual(build().today, []);
  store.setJob(retry.id, { status: 'done' });
  assert.deepEqual(build().today, []);
  assert.equal(build().repos[0].job, null);
});

test('platforms report their posted count and staleness', () => {
  const { store, clock, repo, build } = setup();
  const [x] = keep(store, repo.id, 'One', ['x']).posts;
  posted(store, x.id, '1', 'https://x.com/dan/status/1');
  const postedAt = clock.at;
  clock.at += 3 * DAY;
  assert.deepEqual(build().platforms.map((p) => [p.key, p.name, p.posts, p.staleSince]), [
    ['reddit', 'Reddit', 0, null],
    ['hn', 'HN', 0, null],
    ['x', 'X', 1, postedAt],
  ]);
});

test('statsUrl opens the X profile of the newest posted link', () => {
  const { store, clock, repo, build } = setup();
  const urls = () => Object.fromEntries(build().platforms.map((p) => [p.key, p.statsUrl]));
  assert.deepEqual(urls(), {
    reddit: 'https://www.reddit.com/user/me/submitted/',
    hn: 'https://news.ycombinator.com/',
    x: 'https://x.com/home',
  });

  const send = (name: string, platform: Platform, externalId: string, url: string) => {
    clock.at += 1000;
    const [post] = keep(store, repo.id, name, [platform]).posts;
    posted(store, post.id, externalId, url);
  };
  send('a', 'x', '1', 'https://x.com/old/status/1');
  send('b', 'x', '2', 'https://x.com/dan/status/2');
  send('c', 'x', '3', 'https://x.com/i/status/3');
  send('d', 'reddit', 'aaa', 'https://www.reddit.com/comments/aaa');
  send('e', 'reddit', 'bbb', 'https://www.reddit.com/comments/bbb');
  send('f', 'hn', '7', 'https://news.ycombinator.com/item?id=7');

  assert.deepEqual(urls(), {
    reddit: 'https://www.reddit.com/user/me/submitted/',
    hn: 'https://news.ycombinator.com/item?id=7',
    x: 'https://x.com/dan',
  });
});

test('views, humanizer and now are passed through', () => {
  const { store, clock } = setup();
  const state = buildState(store, config, ['plain'], clock.at);
  assert.deepEqual([state.views, state.humanizer, state.now], [['plain'], false, clock.at]);
  const withHumanizer = { ...config, humanizer: { command: null, url: 'http://localhost:1', tinker: null } };
  assert.equal(buildState(store, withHumanizer, [], clock.at).humanizer, true);
  const withTinker = {
    ...config,
    humanizer: {
      command: null,
      url: null,
      tinker: {
        model: 'thinkingmachines/Inkling-2-Mini:peft:65536:free;tinker://example',
        baseUrl: 'https://serving.thinkingmachines.dev/prod/oai/api/v1',
        apiKeyEnv: 'TINKER_API_KEY',
        systemPrompt: 'Rewrite naturally.',
        temperature: 0.7,
        maxTokens: 512,
      },
    },
  };
  assert.equal(buildState(store, withTinker, [], clock.at).humanizer, true);
});

test('a campaign keeps its failed job while the repo is busy with another', () => {
  const { store, build, repo } = setup();
  const first = keep(store, repo.id, 'One').campaign;
  const second = keep(store, repo.id, 'Two').campaign;
  store.setJob(store.enqueueJob('draft', repo.id, first.id).id, { status: 'failed', error: 'No quota' });
  store.setJob(store.enqueueJob('draft', repo.id, second.id).id, { status: 'running' });
  const [view] = build().repos;
  assert.equal(view.job!.campaignId, second.id);
  assert.deepEqual(view.campaigns.map((c) => [c.name, c.job?.status, c.job?.error]), [
    ['One', 'failed', 'No quota'], ['Two', 'running', null],
  ]);
});

test('a failed draft job goes away once every post has a draft', () => {
  const { store, build, repo } = setup();
  const { campaign, posts } = keep(store, repo.id, 'One', ['hn', 'x']);
  store.setJob(store.enqueueJob('draft', repo.id, campaign.id).id, { status: 'failed', error: 'Stopped' });
  const failed = () => build().today.some((item) => item.kind === 'failed');
  ready(store, posts[0].id);
  assert.equal(failed(), true);
  ready(store, posts[1].id);
  assert.equal(failed(), false);
  assert.equal(build().repos[0].job, null);
});
