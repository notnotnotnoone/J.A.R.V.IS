import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Store } from '../server/store.ts';
import type { Pitch } from '../server/types.ts';

function setup() {
  const clock = { at: 1000 };
  const store = new Store(':memory:', () => clock.at);
  return { store, clock };
}

const repoInput = {
  name: 'clamshell',
  path: '/code/clamshell',
  summary: 'Shut the lid',
  remoteUrl: null,
  media: ['demo.gif'],
};

const pitch = (name: string, extra: Partial<Pitch> = {}): Pitch => ({
  name,
  gist: `${name} gist`,
  evidence: 'README.md',
  platforms: ['hn', 'x'],
  ...extra,
});

/** A repo with one kept campaign and its HN and X posts. */
function withPosts() {
  const env = setup();
  const repo = env.store.addRepo(repoInput);
  const [pitched] = env.store.addPitches(repo.id, [pitch('Launch')]);
  const campaign = env.store.keepCampaign(pitched.id);
  const [hn, x] = env.store.listPosts(campaign.id);
  return { ...env, repo, campaign, hn, x };
}

const draft = {
  title: 'Agent title',
  body: 'Agent body',
  subreddit: 'r/windows',
  facts: ['40 commits'],
  replies: [{ question: 'Why?', answer: 'Battery' }],
};

test('adding the same path twice returns the same repo', () => {
  const { store } = setup();
  const first = store.addRepo(repoInput);
  const second = store.addRepo({ ...repoInput, name: 'other' });
  assert.deepEqual(first, { ...repoInput, id: first.id, stars: null, createdAt: 1000 });
  assert.deepEqual(second, first);
  assert.deepEqual(store.listRepos(), [first]);
});

test('repos are found by id and by name ignoring case', () => {
  const { store } = setup();
  const repo = store.addRepo({ ...repoInput, name: 'Éclair' });
  assert.deepEqual(store.getRepo(repo.id), repo);
  assert.deepEqual(store.findRepo('éCLAIR'), repo);
  assert.equal(store.getRepo(99), null);
  assert.equal(store.findRepo('nope'), null);
});

test('updateRepo changes only the given fields', () => {
  const { store } = setup();
  const repo = store.addRepo(repoInput);
  store.updateRepo(repo.id, { stars: 7, media: ['a.mp4'], remoteUrl: 'https://example.test/r' });
  assert.deepEqual(store.getRepo(repo.id), {
    ...repo, stars: 7, media: ['a.mp4'], remoteUrl: 'https://example.test/r',
  });
  store.updateRepo(repo.id, { summary: 'New', remoteUrl: null });
  const after = store.getRepo(repo.id);
  assert.equal(after?.summary, 'New');
  assert.equal(after?.remoteUrl, null);
  assert.equal(after?.stars, 7);
});

test('pitches start as pitched with no label', () => {
  const { store } = setup();
  const repo = store.addRepo(repoInput);
  const added = store.addPitches(repo.id, [pitch('Launch', { kind: 'launch' }), pitch('Battery')]);
  assert.deepEqual(added[0], {
    id: added[0].id, repoId: repo.id, label: null, name: 'Launch', gist: 'Launch gist',
    evidence: 'README.md', kind: 'launch', platforms: ['hn', 'x'], status: 'pitched',
    rejectReason: null, createdAt: 1000,
  });
  assert.equal(added[1].kind, 'text');
  assert.deepEqual(store.listCampaigns(repo.id), added);
  assert.deepEqual(store.getCampaign(added[1].id), added[1]);
  assert.equal(store.getCampaign(99), null);
});

test('a pitch with the same name as an existing one is skipped, ignoring case', () => {
  const { store } = setup();
  const repo = store.addRepo(repoInput);
  const other = store.addRepo({ ...repoInput, name: 'other', path: '/code/other' });
  const [, kept, rejected] = store.addPitches(repo.id, [pitch('Pitched'), pitch('Kept'), pitch('Rejected')]);
  store.keepCampaign(kept.id);
  store.rejectCampaign(rejected.id, null);

  const added = store.addPitches(repo.id, [
    pitch('PITCHED'), pitch('kept'), pitch('rejected'), pitch('Fresh'), pitch('fresh'),
  ]);

  assert.deepEqual(added.map((c) => c.name), ['Fresh']);
  assert.equal(store.listCampaigns(repo.id).length, 4);
  assert.equal(store.addPitches(other.id, [pitch('Kept')]).length, 1);
});

test('keeping assigns C1 then C2 and creates one drafting post per platform', () => {
  const { store } = setup();
  const repo = store.addRepo(repoInput);
  const other = store.addRepo({ ...repoInput, name: 'other', path: '/code/other' });
  const [a, b] = store.addPitches(repo.id, [pitch('A'), pitch('B', { platforms: ['reddit'] })]);
  const [c] = store.addPitches(other.id, [pitch('C')]);

  assert.equal(store.keepCampaign(b.id).label, 'C1');
  const second = store.keepCampaign(a.id);
  assert.equal(second.label, 'C2');
  assert.equal(second.status, 'kept');
  assert.equal(store.keepCampaign(c.id).label, 'C1');

  const posts = store.listPosts(a.id);
  assert.deepEqual(posts.map((p) => p.platform), ['hn', 'x']);
  assert.deepEqual(posts[0], {
    id: posts[0].id, campaignId: a.id, platform: 'hn', status: 'drafting', title: '', body: '',
    subreddit: null, agentTitle: '', agentBody: '', note: null, facts: [], replies: [],
    url: null, externalId: null, openedAt: null, postedAt: null, createdAt: 1000,
  });
  assert.equal(store.listPosts().length, 5);
});

test('keeping twice does not create more posts or change the label', () => {
  const { store, campaign } = withPosts();
  assert.deepEqual(store.keepCampaign(campaign.id), campaign);
  assert.equal(store.listPosts().length, 2);
});

test('rejecting stores the reason', () => {
  const { store } = setup();
  const repo = store.addRepo(repoInput);
  const [a, b] = store.addPitches(repo.id, [pitch('A'), pitch('B')]);
  const rejected = store.rejectCampaign(a.id, 'Too salesy');
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.rejectReason, 'Too salesy');
  assert.deepEqual(store.getCampaign(a.id), rejected);
  assert.equal(store.rejectCampaign(b.id, null).rejectReason, null);
});

test('keeping a rejected campaign clears the reason', () => {
  const { store } = setup();
  const repo = store.addRepo(repoInput);
  const [a] = store.addPitches(repo.id, [pitch('A')]);
  store.rejectCampaign(a.id, 'No');
  const kept = store.keepCampaign(a.id);
  assert.equal(kept.status, 'kept');
  assert.equal(kept.rejectReason, null);
});

test('rejecting a kept campaign throws', () => {
  const { store, campaign } = withPosts();
  assert.throws(() => store.rejectCampaign(campaign.id, 'late'));
  assert.equal(store.getCampaign(campaign.id)?.status, 'kept');
});

test('saveDraft fills title, body, agentTitle and agentBody and stays drafting', () => {
  const { store, x } = withPosts();
  const saved = store.saveDraft(x.id, draft);
  assert.deepEqual(saved, {
    ...x, ...draft, agentTitle: 'Agent title', agentBody: 'Agent body', status: 'drafting',
  });
  assert.deepEqual(store.getPost(x.id), saved);
});

test('markReady replaces title and body but leaves agentTitle and agentBody', () => {
  const { store, x } = withPosts();
  store.saveDraft(x.id, draft);
  const ready = store.markReady(x.id, { title: 'Human title', body: 'Human body', note: 'Humanizer failed' });
  assert.equal(ready.status, 'ready');
  assert.equal(ready.title, 'Human title');
  assert.equal(ready.body, 'Human body');
  assert.equal(ready.note, 'Humanizer failed');
  assert.equal(ready.agentTitle, 'Agent title');
  assert.equal(ready.agentBody, 'Agent body');
});

test('editPost changes only the given fields', () => {
  const { store, x } = withPosts();
  const saved = store.saveDraft(x.id, draft);
  assert.deepEqual(store.editPost(x.id, { body: 'Edited' }), { ...saved, body: 'Edited' });
  assert.deepEqual(store.editPost(x.id, { title: 'T', subreddit: null }), {
    ...saved, title: 'T', body: 'Edited', subreddit: null,
  });
  assert.deepEqual(store.editPost(x.id, {}), store.getPost(x.id));
});

test('markOpened stores when the submit page was opened', () => {
  const { store, clock, x } = withPosts();
  clock.at = 2000;
  assert.deepEqual(store.markOpened(x.id), { ...x, openedAt: 2000 });
});

test('markPosted stores url, externalId and postedAt', () => {
  const { store, clock, x } = withPosts();
  clock.at = 3000;
  const posted = store.markPosted(x.id, { url: 'https://x.com/a/status/1', externalId: '1' });
  assert.deepEqual(posted, {
    ...x, status: 'posted', url: 'https://x.com/a/status/1', externalId: '1', postedAt: 3000,
  });
});

test('correcting a link keeps the time it was posted', () => {
  const { store, clock, x } = withPosts();
  clock.at = 3000;
  store.markPosted(x.id, { url: 'https://x.com/a/status/1', externalId: '1' });
  clock.at = 9000;
  const fixed = store.markPosted(x.id, { url: 'https://x.com/a/status/2', externalId: '2' });
  assert.equal(fixed.externalId, '2');
  assert.equal(fixed.postedAt, 3000);
});

test('a second post with the same platform and externalId throws', () => {
  const { store, repo, hn, x } = withPosts();
  const [b] = store.addPitches(repo.id, [pitch('B')]);
  const [, secondX] = store.listPosts(store.keepCampaign(b.id).id);
  store.markPosted(x.id, { url: 'https://x.com/a/status/1', externalId: '1' });
  store.markPosted(hn.id, { url: 'https://news.ycombinator.com/item?id=1', externalId: '1' });
  assert.throws(() => store.markPosted(secondX.id, { url: 'https://x.com/a/status/1', externalId: '1' }));
  assert.equal(store.getPost(secondX.id)?.status, 'drafting');
});

test('latestStat returns the newest', () => {
  const { store, clock, x } = withPosts();
  assert.equal(store.latestStat(x.id), null);
  const stat = { postId: x.id, comments: null, views: null, source: 'extension' as const };
  clock.at = 5000;
  store.addStat({ ...stat, score: 9 });
  clock.at = 4000;
  store.addStat({ ...stat, score: 2 });
  assert.deepEqual(store.latestStat(x.id), { ...stat, score: 9, takenAt: 5000 });
  clock.at = 5000;
  store.addStat({ ...stat, score: 10, source: 'api' });
  assert.equal(store.latestStat(x.id)?.score, 10);
});

test('enqueueJob returns the existing job when the same one is queued or running', () => {
  const { store, repo, campaign } = withPosts();
  const pitchJob = store.enqueueJob('pitch', repo.id, null);
  assert.deepEqual(pitchJob, {
    id: pitchJob.id, kind: 'pitch', repoId: repo.id, campaignId: null,
    pitchStyle: null, status: 'queued', error: null, createdAt: 1000, finishedAt: null,
  });
  assert.deepEqual(store.enqueueJob('pitch', repo.id, null), pitchJob);
  assert.notEqual(store.enqueueJob('draft', repo.id, campaign.id).id, pitchJob.id);

  store.setJob(pitchJob.id, { status: 'running' });
  assert.equal(store.enqueueJob('pitch', repo.id, null).id, pitchJob.id);

  store.setJob(pitchJob.id, { status: 'done' });
  assert.notEqual(store.enqueueJob('pitch', repo.id, null).id, pitchJob.id);
});

test('jobs run oldest first, record how they ended and list newest first', () => {
  const { store, clock, repo, campaign } = withPosts();
  const first = store.enqueueJob('pitch', repo.id, null);
  clock.at = 2000;
  const second = store.enqueueJob('draft', repo.id, campaign.id);
  assert.deepEqual(store.listJobs().map((j) => j.id), [second.id, first.id]);
  assert.deepEqual(store.nextQueuedJob(), first);

  store.setJob(first.id, { status: 'running' });
  assert.deepEqual(store.nextQueuedJob(), second);
  clock.at = 3000;
  store.setJob(first.id, { status: 'failed', error: 'Claude quit' });
  assert.deepEqual(store.listJobs()[1], { ...first, status: 'failed', error: 'Claude quit', finishedAt: 3000 });

  store.setJob(second.id, { status: 'done' });
  assert.equal(store.nextQueuedJob(), null);
});

test('failInterruptedJobs turns running and queued jobs into failed', () => {
  const { store, clock, repo, campaign } = withPosts();
  const running = store.enqueueJob('pitch', repo.id, null);
  store.setJob(running.id, { status: 'running' });
  store.enqueueJob('draft', repo.id, campaign.id);
  const done = store.enqueueJob('draft', repo.id, null);
  store.setJob(done.id, { status: 'done' });

  clock.at = 9000;
  assert.equal(store.failInterruptedJobs(), 2);
  const jobs = store.listJobs();
  assert.deepEqual(jobs.map((j) => j.status), ['done', 'failed', 'failed']);
  assert.equal(jobs[1].error, 'Stopped when the app closed');
  assert.equal(jobs[2].error, 'Stopped when the app closed');
  assert.equal(jobs[2].finishedAt, 9000);
  assert.equal(store.failInterruptedJobs(), 0);
});

test('touchAgent records when each agent was last seen', () => {
  const { store, clock } = setup();
  store.touchAgent('Codex');
  store.touchAgent('Claude');
  clock.at = 2000;
  store.touchAgent('Codex');
  assert.deepEqual(store.listAgents(), [
    { name: 'Claude', lastSeen: 1000 },
    { name: 'Codex', lastSeen: 2000 },
  ]);
});

test('removeRepo deletes its campaigns, posts, stats and jobs', () => {
  const { store, repo, campaign, x } = withPosts();
  store.addStat({ postId: x.id, score: 1, comments: 0, views: 3, source: 'api' });
  store.enqueueJob('pitch', repo.id, null);
  store.enqueueJob('draft', repo.id, campaign.id);

  store.removeRepo(repo.id);

  assert.deepEqual(store.listRepos(), []);
  assert.deepEqual(store.listCampaigns(repo.id), []);
  assert.deepEqual(store.listPosts(), []);
  assert.equal(store.latestStat(x.id), null);
  assert.deepEqual(store.listJobs(), []);
});

test('unknown ids say what is missing', () => {
  const { store } = setup();
  assert.throws(() => store.updateRepo(9, { stars: 1 }), { message: 'No repo with id 9' });
  assert.throws(() => store.removeRepo(9), { message: 'No repo with id 9' });
  assert.throws(() => store.addPitches(9, [pitch('A')]), { message: 'No repo with id 9' });
  assert.throws(() => store.enqueueJob('pitch', 9, null), { message: 'No repo with id 9' });
  assert.throws(() => store.enqueueJob('draft', store.addRepo(repoInput).id, 9), { message: 'No campaign with id 9' });
  assert.throws(() => store.keepCampaign(9), { message: 'No campaign with id 9' });
  assert.throws(() => store.rejectCampaign(9, null), { message: 'No campaign with id 9' });
  assert.throws(() => store.saveDraft(9, draft), { message: 'No post with id 9' });
  assert.throws(() => store.markReady(9, { title: '', body: '', note: null }), { message: 'No post with id 9' });
  assert.throws(() => store.editPost(9, { body: 'b' }), { message: 'No post with id 9' });
  assert.throws(() => store.markOpened(9), { message: 'No post with id 9' });
  assert.throws(() => store.markPosted(9, { url: 'u', externalId: 'e' }), { message: 'No post with id 9' });
  assert.throws(
    () => store.addStat({ postId: 9, score: null, comments: null, views: null, source: 'api' }),
    { message: 'No post with id 9' },
  );
  assert.throws(() => store.setJob(9, { status: 'done' }), { message: 'No job with id 9' });
});

test('onChange fires after a write and stops after unsubscribe', () => {
  const { store } = setup();
  const seen: number[] = [];
  const off = store.onChange(() => seen.push(store.listRepos().length));
  const repo = store.addRepo(repoInput);
  assert.deepEqual(seen, [1]);
  store.addRepo(repoInput);
  store.listRepos();
  assert.deepEqual(seen, [1]);
  const [a] = store.addPitches(repo.id, [pitch('A')]);
  store.keepCampaign(a.id);
  assert.equal(seen.length, 3);
  off();
  store.touchAgent('Claude');
  assert.equal(seen.length, 3);
});

test('data survives closing and reopening a file database', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis store '));
  const file = join(dir, 'nested data', 'jarvis.db');

  const first = new Store(file);
  const before = Date.now();
  const repo = first.addRepo(repoInput);
  const [a] = first.addPitches(repo.id, [pitch('A')]);
  const campaign = first.keepCampaign(a.id);
  const posts = first.listPosts();
  first.close();

  const second = new Store(file);
  t.after(() => {
    second.close();
    rmSync(dir, { recursive: true, force: true });
  });
  assert.ok(repo.createdAt >= before && repo.createdAt <= Date.now());
  assert.deepEqual(second.listRepos(), [repo]);
  assert.deepEqual(second.listCampaigns(repo.id), [campaign]);
  assert.deepEqual(second.listPosts(), posts);
});

test('a platform listed twice gives one post', () => {
  const { store } = setup();
  const repo = store.addRepo(repoInput);
  const [pitched] = store.addPitches(repo.id, [pitch('Launch', { platforms: ['x', 'x'] })]);
  assert.equal(store.listPosts(store.keepCampaign(pitched.id).id).length, 1);
});

test('a posted post cannot be drafted or made ready again', () => {
  const { store, x } = withPosts();
  store.markPosted(x.id, { url: 'https://x.com/a/status/1', externalId: '1' });
  const draft = { title: '', body: 'new', subreddit: null, facts: [], replies: [] };
  assert.throws(() => store.saveDraft(x.id, draft), /already posted/);
  assert.throws(() => store.markReady(x.id, { title: '', body: 'new', note: null }), /already posted/);
  assert.equal(store.getPost(x.id)?.status, 'posted');
});

test('a job must match the repo of its campaign', () => {
  const { store, campaign } = withPosts();
  const other = store.addRepo({ ...repoInput, name: 'stash', path: '/code/stash' });
  assert.throws(() => store.enqueueJob('draft', other.id, campaign.id), /not in repo/);
});

test('two repos never share a name', () => {
  const { store } = setup();
  const names = ['/a/shop', '/b/shop', '/c/Shop'].map((path) => store.addRepo({ ...repoInput, name: path.slice(3), path }).name);
  assert.deepEqual(names, ['shop', 'shop 2', 'Shop 3']);
});

test('a corrected link drops the numbers of the page it pointed to', () => {
  const store = new Store(':memory:');
  const repo = store.addRepo({ name: 'a', path: '/a', summary: '', remoteUrl: null, media: [] });
  const [pitched] = store.addPitches(repo.id, [{ name: 'A', gist: 'g', evidence: 'e', platforms: ['hn'] }]);
  store.keepCampaign(pitched.id);
  const [post] = store.listPosts();
  store.markPosted(post.id, { url: 'https://news.ycombinator.com/item?id=1', externalId: '1' });
  store.addStat({ postId: post.id, score: 900, comments: 9, views: null, source: 'api' });
  store.markPosted(post.id, { url: 'https://news.ycombinator.com/item?id=1', externalId: '1' });
  assert.equal(store.latestStat(post.id)!.score, 900);
  store.markPosted(post.id, { url: 'https://news.ycombinator.com/item?id=2', externalId: '2' });
  assert.equal(store.latestStat(post.id), null);
});
