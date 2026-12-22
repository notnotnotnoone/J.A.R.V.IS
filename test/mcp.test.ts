import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../server/http.ts';
import { createMcpHandler } from '../server/mcp.ts';
import { Store } from '../server/store.ts';
import type { Config, Pitch } from '../server/types.ts';
import { listen } from './listen.ts';

const ROOT = join(import.meta.dirname, '..');

const config: Config = {
  port: 4747,
  dataDir: 'data',
  claudeModel: null,
  cooldownHours: { hn: 72, reddit: 168, x: 12 },
  staleHours: 48,
  humanizer: { command: null, url: null, tinker: null },
};

const pitch = (name: string, p: Partial<Pitch> = {}): Pitch => ({
  name, gist: `${name} gist`, evidence: `${name} evidence`, platforms: ['reddit', 'hn'], ...p,
});

async function start(t: TestContext) {
  const store = new Store(':memory:');
  const server = createApp({
    store, config, root: ROOT, onJob: () => {}, mcp: createMcpHandler({ store, config }),
  });
  await listen(server);
  const clients: Client[] = [];
  t.after(async () => {
    for (const client of clients) await client.close();
    server.closeAllConnections();
    server.close();
    store.close();
  });
  const url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);

  const connect = async (name = 'test-agent') => {
    const client = new Client({ name, version: '1' });
    await client.connect(new StreamableHTTPClientTransport(url));
    clients.push(client);
    return client;
  };
  const addRepo = (name = 'clamshell') => store.addRepo({
    name, path: join(ROOT, 'no such folder', name), summary: 'Shut the lid',
    remoteUrl: `https://github.com/me/${name}`, media: ['docs/demo.gif'],
  });
  return { store, connect, addRepo, url };
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args }) as
    { isError?: boolean; content: { type: string; text: string }[] };
  const { text } = result.content[0];
  return {
    failed: result.isError === true,
    text,
    data: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : undefined,
  };
}

test('lists exactly the five tools', async (t) => {
  const { connect } = await start(t);
  const { tools } = await (await connect()).listTools();
  assert.deepEqual(
    tools.map((tool) => tool.name).sort(),
    ['get_repo', 'get_work', 'list_repos', 'pitch_campaigns', 'submit_draft'],
  );
  for (const tool of tools) assert.ok(tool.description);
});

test('pitch_campaigns adds pitches and updates the repo summary', async (t) => {
  const { store, connect, addRepo } = await start(t);
  const repo = addRepo();
  store.addPitches(repo.id, [pitch('Lid')]);
  const client = await connect();

  const reply = await call(client, 'pitch_campaigns', {
    repo: 'CLAMSHELL', summary: 'Keeps a laptop awake', pitches: [pitch('lid'), pitch('Heat'), pitch('Heat')],
  });
  assert.equal(reply.failed, false);
  assert.deepEqual(reply.data, { added: ['Heat'], skipped: ['lid', 'Heat'] });
  assert.equal(store.getRepo(repo.id)!.summary, 'Keeps a laptop awake');
  assert.deepEqual(store.listCampaigns(repo.id).map((c) => c.name), ['Lid', 'Heat']);

  const listed = await call(client, 'list_repos');
  assert.deepEqual(listed.data, [{ name: 'clamshell', summary: 'Keeps a laptop awake', pitches: 2, kept: 0 }]);
});

test('pitch_campaigns refuses 13 pitches', async (t) => {
  const { store, connect, addRepo } = await start(t);
  const repo = addRepo();
  const pitches = Array.from({ length: 13 }, (_, i) => pitch(`P${i}`));
  const reply = await call(await connect(), 'pitch_campaigns', { repo: 'clamshell', summary: 's', pitches });
  assert.equal(reply.failed, true);
  assert.match(reply.text, /Send 1 to 12 pitches/);
  assert.equal(store.listCampaigns(repo.id).length, 0);
  assert.equal(store.getRepo(repo.id)!.summary, 'Shut the lid');
});

test('get_work leaves out drafted posts', async (t) => {
  const { store, connect, addRepo } = await start(t);
  const repo = addRepo();
  const other = addRepo('other');
  const [lid] = store.addPitches(repo.id, [pitch('Lid')]);
  const [heat] = store.addPitches(other.id, [pitch('Heat', { platforms: ['x'] })]);
  store.keepCampaign(lid.id);
  store.keepCampaign(heat.id);
  const [reddit, hn, x] = store.listPosts();
  const client = await connect();

  const all = await call(client, 'get_work');
  assert.deepEqual(all.data.map((w: any) => w.postId), [reddit.id, hn.id, x.id]);
  const { rules, ...first } = all.data[0];
  assert.deepEqual(first, {
    postId: reddit.id, platform: 'reddit', repo: 'clamshell', path: repo.path,
    label: 'C1', campaign: 'Lid', gist: 'Lid gist', evidence: 'Lid evidence',
  });
  assert.match(rules, /250 words/);
  assert.match(all.data[1].rules, /facts only/);

  const submitted = await call(client, 'submit_draft', { postId: hn.id, facts: ['one', 'two', 'three'] });
  assert.deepEqual(submitted.data, { ok: true });
  store.saveDraft(reddit.id, { title: 't', body: 'b', subreddit: 's', facts: [], replies: [] });

  assert.deepEqual((await call(client, 'get_work')).data.map((w: any) => w.postId), [x.id]);
  assert.deepEqual((await call(client, 'get_work', { repo: 'clamshell' })).data, []);
});

test('submit_draft returns problems with isError', async (t) => {
  const { store, connect, addRepo } = await start(t);
  const [lid] = store.addPitches(addRepo().id, [pitch('Lid')]);
  store.keepCampaign(lid.id);
  const [reddit] = store.listPosts();
  const client = await connect();

  const sloppy = await call(client, 'submit_draft', { postId: reddit.id, body: 'Seamless' });
  assert.equal(sloppy.failed, true);
  assert.deepEqual(sloppy.data, { problems: ['Add a title', 'Name a subreddit', 'Remove "seamless"'] });

  const unknown = await call(client, 'submit_draft', { postId: 999 });
  assert.equal(unknown.failed, true);
  assert.deepEqual(unknown.data, { problems: ['There is no post with id 999'] });

  const fixed = await call(client, 'submit_draft', {
    postId: reddit.id, title: 'T', body: 'Plain words.', subreddit: 'programming',
    replies: [{ question: 'Why', answer: 'Because' }],
  });
  assert.equal(fixed.failed, false);
  assert.equal(store.getPost(reddit.id)!.status, 'ready');
  assert.deepEqual(store.getPost(reddit.id)!.replies, [{ question: 'Why', answer: 'Because' }]);
});

test('get_repo includes the reject reason in taste', async (t) => {
  const { store, connect, addRepo } = await start(t);
  const repo = addRepo();
  const other = addRepo('other');
  const [no] = store.addPitches(other.id, [pitch('Nope')]);
  store.rejectCampaign(no.id, 'Reads like an ad');
  const [yes, waiting] = store.addPitches(repo.id, [pitch('Yes', { platforms: ['reddit'] }), pitch('Waiting')]);
  store.keepCampaign(yes.id);
  const [older] = store.addPitches(other.id, [pitch('Older', { platforms: ['reddit'] })]);
  store.keepCampaign(older.id);
  const [mine, theirs] = store.listPosts();
  for (const [post, id, score] of [[mine, 'a', 30], [theirs, 'b', 10]] as const) {
    store.markPosted(post.id, { url: `https://www.reddit.com/comments/${id}`, externalId: id });
    store.addStat({ postId: post.id, score, comments: 0, views: null, source: 'api' });
  }

  const reply = await call(await connect(), 'get_repo', { repo: 'clamshell' });
  const { taste, ...details } = reply.data;
  assert.deepEqual(details, {
    name: 'clamshell', summary: 'Shut the lid', path: repo.path, remote: 'https://github.com/me/clamshell',
    commits: [], media: ['docs/demo.gif'],
    campaigns: [
      { name: 'Yes', gist: 'Yes gist', status: 'kept' },
      { name: waiting.name, gist: 'Waiting gist', status: 'pitched' },
    ],
  });
  assert.deepEqual(taste.rejected, [{ name: 'Nope', gist: 'Nope gist', reason: 'Reads like an ad' }]);
  assert.deepEqual(taste.kept, [{ name: 'Older', gist: 'Older gist' }, { name: 'Yes', gist: 'Yes gist' }]);
  assert.deepEqual(
    taste.results.toSorted((a: any, b: any) => a.vsAverage - b.vsAverage),
    [{ campaign: 'Older', platform: 'reddit', vsAverage: 0.3 }, { campaign: 'Yes', platform: 'reddit', vsAverage: 3 }],
  );
});

test('taste keeps the newest 20', async (t) => {
  const { store, connect, addRepo } = await start(t);
  const repo = addRepo();
  for (const campaign of store.addPitches(repo.id, Array.from({ length: 25 }, (_, i) => pitch(`P${i}`)))) {
    store.rejectCampaign(campaign.id, null);
  }
  const { rejected } = (await call(await connect(), 'get_repo', { repo: 'clamshell' })).data.taste;
  assert.equal(rejected.length, 20);
  assert.equal(rejected[0].name, 'P24');
});

test('an unknown repo gives a readable error that lists the known names', async (t) => {
  const { connect, addRepo } = await start(t);
  const client = await connect();
  const none = await call(client, 'get_repo', { repo: 'nope' });
  assert.equal(none.failed, true);
  assert.deepEqual(none.data, { problems: ['There is no repo named "nope". No repos are added yet'] });

  addRepo();
  addRepo('other');
  for (const [name, args] of [
    ['get_repo', { repo: 'nope' }],
    ['get_work', { repo: 'nope' }],
    ['pitch_campaigns', { repo: 'nope', summary: 's', pitches: [pitch('P')] }],
  ] as const) {
    const reply = await call(client, name, args);
    assert.equal(reply.failed, true);
    assert.deepEqual(reply.data, { problems: ['There is no repo named "nope". Known repos: clamshell, other'] });
  }
});

test('the client name is recorded as a seen agent', async (t) => {
  const { store, connect } = await start(t);
  await call(await connect('claude-code'), 'list_repos');
  await call(await connect('codex'), 'list_repos');
  assert.deepEqual(store.listAgents().map((a) => a.name), ['Claude', 'codex']);
});

test('two clients can be connected at once', async (t) => {
  const { connect, addRepo } = await start(t);
  addRepo();
  const [one, two] = await Promise.all([connect('one'), connect('two')]);
  const replies = await Promise.all([call(one, 'list_repos'), call(two, 'list_repos'), call(one, 'list_repos')]);
  for (const reply of replies) assert.equal(reply.data[0].name, 'clamshell');
});

test('an unknown session gets a 404', async (t) => {
  const { url } = await start(t);
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-session-id': 'gone',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  await response.text();
  assert.equal(response.status, 404);
});

test('only the sessions unused for longest are dropped', async (t) => {
  const { connect } = await start(t);
  const first = await connect();
  const second = await connect();
  for (let n = 0; n < 48; n++) await connect();
  await call(first, 'list_repos');
  await connect();
  assert.equal((await call(first, 'list_repos')).failed, false);
  await assert.rejects(call(second, 'list_repos'), /Session not found/);
});
