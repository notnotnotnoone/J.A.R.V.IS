import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { startPolls } from '../server/polls.ts';
import { Store } from '../server/store.ts';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const hnUrl = (id: string) => `https://hn.algolia.com/api/v1/items/${id}`;
const repoUrl = 'https://api.github.com/repos/someone/lid';

const item = {
  points: 12,
  children: [{ children: [{ children: [] }, { children: [] }] }, { children: [] }],
};

function setup(t: TestContext, answers: Record<string, unknown>) {
  const clock = { at: 100 * DAY };
  const store = new Store(':memory:', () => clock.at);
  const repo = store.addRepo({
    name: 'lid', path: '/code/lid', summary: '', remoteUrl: 'https://github.com/someone/lid', media: [],
  });
  const asked: { url: string; headers: Record<string, string> }[] = [];
  const fake = (async (url: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(url), headers: init!.headers as Record<string, string> });
    const answer = answers[String(url)];
    if (answer === undefined) return new Response('no', { status: 404 });
    if (answer instanceof Error) throw answer;
    return Response.json(answer);
  }) as typeof fetch;
  const polls = startPolls({ store, fetch: fake, now: () => clock.at });
  t.after(() => polls.stop());
  const warn = t.mock.method(console, 'warn', () => {});

  let campaigns = 0;
  const posted = (externalId: string) => {
    const [pitched] = store.addPitches(repo.id, [
      { name: `Campaign ${++campaigns}`, gist: 'g', evidence: 'e', platforms: ['hn'] },
    ]);
    const [post] = store.listPosts(store.keepCampaign(pitched.id).id);
    return store.markPosted(post.id, { url: `https://news.ycombinator.com/item?id=${externalId}`, externalId });
  };
  const urls = () => asked.map((a) => a.url);
  return { store, repo, clock, polls, asked, urls, warn, posted };
}

test('HN points and comment count are saved for posted HN posts under 30 days old', async (t) => {
  const { store, clock, polls, urls, posted } = setup(t, { [hnUrl('1')]: item, [hnUrl('2')]: item });
  const old = posted('1');
  clock.at += 30 * DAY;
  const fresh = posted('2');
  await polls.runOnce();
  assert.deepEqual(store.latestStat(fresh.id), {
    postId: fresh.id, takenAt: clock.at, score: 12, comments: 4, views: null, source: 'api',
  });
  assert.equal(store.latestStat(old.id), null);
  assert.ok(!urls().includes(hnUrl('1')));
});

test('GitHub stars are saved for github.com remotes', async (t) => {
  const { store, repo, polls, asked, urls } = setup(t, { [repoUrl]: { stargazers_count: 321 } });
  store.addRepo({ name: 'other', path: '/code/other', summary: '', remoteUrl: 'https://gitlab.com/a/b', media: [] });
  await polls.runOnce();
  assert.equal(store.getRepo(repo.id)!.stars, 321);
  assert.deepEqual(urls(), [repoUrl]);
  assert.equal(asked[0].headers['user-agent'], 'jarvis-local');
});

test('one failing request does not stop the others', async (t) => {
  const { store, repo, polls, posted, warn } = setup(t, {
    [hnUrl('1')]: new Error('offline'), [hnUrl('2')]: item, [repoUrl]: { stargazers_count: 5 },
  });
  posted('1');
  posted('3');
  posted('4');
  const good = posted('2');
  await polls.runOnce();
  assert.equal(store.latestStat(good.id)!.score, 12);
  assert.equal(store.getRepo(repo.id)!.stars, 5);
  // Each kind of failure is said once, however many posts it hits.
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments[0]), [
    'Could not read HN stats: offline', 'Could not read HN stats: HTTP 404',
  ]);
});

test('a strange answer saves nothing', async (t) => {
  const { store, repo, polls, posted } = setup(t, {
    [hnUrl('1')]: { points: null, children: 'no' }, [repoUrl]: { stargazers_count: -2 },
  });
  const post = posted('1');
  await polls.runOnce();
  assert.equal(store.latestStat(post.id), null);
  assert.equal(store.getRepo(repo.id)!.stars, null);
});

test('a second runOnce within the hour does not ask GitHub again. HN is asked at most every 10 minutes', async (t) => {
  const { clock, polls, urls, posted } = setup(t, { [hnUrl('1')]: item, [repoUrl]: { stargazers_count: 5 } });
  posted('1');
  const count = (url: string) => urls().filter((u) => u === url).length;
  await polls.runOnce();
  clock.at += 9 * MINUTE;
  await polls.runOnce();
  assert.deepEqual([count(hnUrl('1')), count(repoUrl)], [1, 1]);
  clock.at += MINUTE;
  await polls.runOnce();
  assert.deepEqual([count(hnUrl('1')), count(repoUrl)], [2, 1]);
  clock.at += 50 * MINUTE;
  await polls.runOnce();
  assert.deepEqual([count(hnUrl('1')), count(repoUrl)], [3, 2]);
});
