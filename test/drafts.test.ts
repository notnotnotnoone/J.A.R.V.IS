import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { finishInterruptedDrafts, takeDraft } from '../server/drafts.ts';
import type { Humanize } from '../server/humanize.ts';
import { Store } from '../server/store.ts';
import type { Draft, Platform } from '../server/types.ts';

const FAILED_NOTE = 'Humanizer failed, this is the plain draft';

const draft = (p: Partial<Draft> = {}): Draft => ({
  title: '', body: '', subreddit: null, facts: [], replies: [], ...p,
});
const reddit = (p: Partial<Draft> = {}): Draft => draft({
  title: 'The lid bug took four days', body: 'Windows sleeps on lid close even with a lock held.',
  subreddit: 'programming', ...p,
});

function setup(t: TestContext) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const repo = store.addRepo({
    name: 'clamshell', path: '/code/clamshell', summary: 'Shut the lid', remoteUrl: null, media: [],
  });
  const platforms: Platform[] = ['reddit', 'hn', 'x'];
  const [pitched] = store.addPitches(repo.id, [{ name: 'Lid', gist: 'g', evidence: 'e', platforms }]);
  const campaign = store.keepCampaign(pitched.id);
  const [redditPost, hnPost, xPost] = store.listPosts(campaign.id);
  const take = (id: number, d: Draft, humanize: Humanize | null = null) => takeDraft({ store, humanize }, id, d);
  return { store, repo, take, reddit: redditPost.id, hn: hnPost.id, x: xPost.id };
}

// A humanizer that answers when the test says so.
function held() {
  let release!: (text: string) => void;
  const reply = new Promise<string>((done) => { release = done; });
  return { humanize: () => reply, release };
}

test('a clean Reddit draft becomes ready', async (t) => {
  const { store, take, reddit: id } = setup(t);
  const result = await take(id, reddit());
  assert.ok(result.ok);
  assert.equal(result.post.status, 'ready');
  assert.equal(result.post.body, reddit().body);
  assert.equal(result.post.note, null);
  assert.deepEqual(store.getPost(id), result.post);
});

test('a sloppy draft is refused and nothing is saved', async (t) => {
  const { store, take, reddit: id } = setup(t);
  const before = store.getPost(id);
  const result = await take(id, reddit({ title: 'A seamless tool', subreddit: null }));
  assert.deepEqual(result, { ok: false, problems: ['Name a subreddit', 'Remove "seamless"'] });
  assert.deepEqual(store.getPost(id), before);
});

test('HN refuses a title or body', async (t) => {
  const { take, hn } = setup(t);
  const facts = ['one', 'two', 'three'];
  for (const d of [draft({ title: 'Show HN', facts }), draft({ body: 'Hello', facts })]) {
    assert.deepEqual(await take(hn, d), {
      ok: false, problems: ['HN bans generated text. Send facts and replies only, with no title or body'],
    });
  }
});

test('HN needs at least three facts', async (t) => {
  const { take, hn } = setup(t);
  assert.deepEqual(await take(hn, draft({ facts: ['one', 'two', ' '] })), {
    ok: false, problems: ['Send at least three facts'],
  });
  let humanized = 0;
  const humanize = async () => { humanized++; return 'Generated text'; };
  const facts = ['A seamless one!', 'two', 'three'];
  const replies = [{ question: 'Why', answer: 'Because' }];
  const result = await take(hn, draft({ facts, replies }), humanize);
  assert.ok(result.ok);
  assert.equal(result.post.status, 'ready');
  assert.equal(result.post.title, '');
  assert.equal(result.post.body, '');
  assert.equal(result.post.note, null);
  assert.deepEqual(result.post.facts, facts);
  assert.deepEqual(result.post.replies, replies);
  assert.equal(humanized, 0);
});

test('Reddit needs a title and a subreddit', async (t) => {
  const { take, reddit: id } = setup(t);
  assert.deepEqual(await take(id, reddit({ title: ' ', subreddit: ' ' })), {
    ok: false, problems: ['Add a title', 'Name a subreddit'],
  });
});

test('Reddit and X need a body', async (t) => {
  const { take, reddit: redditId, x } = setup(t);
  assert.deepEqual(await take(redditId, reddit({ body: '  ' })), { ok: false, problems: ['Add a body'] });
  assert.deepEqual(await take(x, draft()), { ok: false, problems: ['Add a body'] });
});

test('the humanizer output becomes the body and the agent body is kept', async (t) => {
  const { take, reddit: id } = setup(t);
  const seen: string[] = [];
  const result = await take(id, reddit(), async (text) => {
    seen.push(text);
    return ' Rewritten \n';
  });
  assert.ok(result.ok);
  assert.deepEqual(seen, [reddit().body]);
  assert.equal(result.post.body, 'Rewritten');
  assert.equal(result.post.agentBody, reddit().body);
  assert.equal(result.post.title, reddit().title);
  assert.equal(result.post.note, null);
});

test('the post stays drafting while the humanizer runs', async (t) => {
  const { store, take, reddit: id } = setup(t);
  const { humanize, release } = held();
  const running = take(id, reddit(), humanize);
  assert.equal(store.getPost(id)!.status, 'drafting');
  assert.equal(store.getPost(id)!.agentBody, reddit().body);
  assert.deepEqual(await take(id, reddit(), humanize), { ok: false, problems: ['That post is already drafted'] });
  release('Rewritten');
  assert.ok((await running).ok);
  assert.equal(store.getPost(id)!.status, 'ready');
});

test('an edit made while the humanizer runs is kept', async (t) => {
  const { store, take, reddit: id } = setup(t);
  const { humanize, release } = held();
  const running = take(id, reddit(), humanize);
  store.editPost(id, { title: 'My title', body: 'My words' });
  release('Rewritten');
  await running;
  assert.equal(store.getPost(id)!.title, 'My title');
  assert.equal(store.getPost(id)!.body, 'My words');
});

test('if the humanizer fails, the plain draft is used', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const { take, reddit: id } = setup(t);
  const result = await take(id, reddit(), async () => { throw new Error('nope'); });
  assert.ok(result.ok);
  assert.equal(result.post.status, 'ready');
  assert.equal(result.post.body, reddit().body);
  assert.equal(result.post.note, FAILED_NOTE);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [['nope']]);
});

test('an empty humanizer reply counts as a failure', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { take, reddit: id } = setup(t);
  const result = await take(id, reddit(), async () => ' \n ');
  assert.ok(result.ok);
  assert.equal(result.post.body, reddit().body);
  assert.equal(result.post.note, FAILED_NOTE);
});

test('a post that is already posted is refused', async (t) => {
  const { store, take, reddit: id } = setup(t);
  store.markPosted(id, { url: 'https://www.reddit.com/comments/abc', externalId: 'abc' });
  assert.deepEqual(await take(id, reddit()), { ok: false, problems: ['That post is already live'] });
});

test('redrafting a ready post is refused', async (t) => {
  const { take, reddit: id } = setup(t);
  await take(id, reddit());
  assert.deepEqual(await take(id, reddit()), { ok: false, problems: ['That post is already drafted'] });
});

test('an unknown post is refused', async (t) => {
  const { take } = setup(t);
  assert.deepEqual(await take(999, reddit()), { ok: false, problems: ['There is no post with id 999'] });
});

test('a repo removed while the humanizer runs is a problem, not a crash', async (t) => {
  const { store, repo, take, reddit: id } = setup(t);
  const { humanize, release } = held();
  const running = take(id, reddit(), humanize);
  store.removeRepo(repo.id);
  release('Rewritten');
  assert.deepEqual(await running, { ok: false, problems: ['That repo was removed while the draft was being rewritten'] });
});

test('a post marked posted while the humanizer runs is a problem, not a crash', async (t) => {
  const { store, take, reddit: id } = setup(t);
  const { humanize, release } = held();
  const running = take(id, reddit(), humanize);
  store.markPosted(id, { url: 'https://www.reddit.com/comments/abc', externalId: 'abc' });
  release('Rewritten');
  assert.deepEqual(await running, { ok: false, problems: ['That post was marked posted while the draft was being rewritten'] });
  assert.equal(store.getPost(id)!.body, reddit().body);
});

test('drafts left mid-humanizing are finished with the plain draft', (t) => {
  const { store, reddit: id, hn, x } = setup(t);
  store.saveDraft(id, reddit());
  store.saveDraft(x, draft({ body: 'Short' }));
  store.markReady(x, { title: '', body: 'Short', note: null });

  assert.equal(finishInterruptedDrafts(store), 1);
  const post = store.getPost(id)!;
  assert.equal(post.status, 'ready');
  assert.equal(post.title, reddit().title);
  assert.equal(post.body, reddit().body);
  assert.equal(post.note, FAILED_NOTE);
  assert.equal(store.getPost(hn)!.status, 'drafting');
  assert.equal(store.getPost(x)!.note, null);
  assert.equal(finishInterruptedDrafts(store), 0);
});

test('an HN title the owner already typed is kept', async (t) => {
  const { store, take, hn } = setup(t);
  store.editPost(hn, { title: 'My own title' });
  const result = await take(hn, draft({ facts: ['one', 'two', 'three'] }));
  assert.ok(result.ok);
  assert.equal(result.post.title, 'My own title');
});

test('HN facts saved just before a crash become ready at the next start', (t) => {
  const { store, hn } = setup(t);
  store.saveDraft(hn, draft({ facts: ['one', 'two', 'three'] }));
  assert.equal(finishInterruptedDrafts(store), 1);
  const post = store.getPost(hn)!;
  assert.deepEqual([post.status, post.title, post.body, post.note], ['ready', '', '', null]);
});
