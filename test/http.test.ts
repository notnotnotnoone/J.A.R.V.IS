import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createApp, type AppDeps } from '../server/http.ts';
import { Store } from '../server/store.ts';
import type { Config, Platform } from '../server/types.ts';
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

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis http é '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(path: string, content = 'x'): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function gitRepo(parent: string, name: string): string {
  const dir = join(parent, name);
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '--quiet'], { cwd: dir });
  return dir;
}

interface Call { body?: unknown; raw?: string; headers?: Record<string, string> }

async function start(t: TestContext, extra: Partial<AppDeps> = {}) {
  const store = new Store(':memory:');
  let jobs = 0;
  const server = createApp({ store, config, root: ROOT, onJob: () => { jobs++; }, ...extra });
  await listen(server);
  t.after(() => {
    server.closeAllConnections();
    server.close();
    store.close();
  });
  const port = (server.address() as AddressInfo).port;

  const call = (method: string, path: string, options: Call = {}) =>
    new Promise<{ status: number; type: string; text: string; data: any }>((done, fail) => {
      const body = options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
      const headers: Record<string, string> = body === undefined
        ? {}
        : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) };
      const request = http.request(
        { host: '127.0.0.1', port, method, path, headers: { ...headers, ...options.headers } },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk) => chunks.push(chunk));
          response.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            const type = response.headers['content-type'] ?? '';
            done({
              status: response.statusCode!, type, text,
              data: type.startsWith('application/json') ? JSON.parse(text) : undefined,
            });
          });
        },
      );
      request.on('error', fail);
      request.end(body);
    });

  return { store, server, port, call, jobs: () => jobs };
}

function seed(store: Store, platforms: Platform[] = ['reddit', 'hn', 'x'], remoteUrl: string | null = null) {
  const repo = store.addRepo({
    name: 'clamshell', path: '/code/clamshell', summary: 'Shut the lid', remoteUrl, media: ['docs/demo.gif'],
  });
  const [pitched] = store.addPitches(repo.id, [{ name: 'Lid', gist: 'g', evidence: 'e', platforms }]);
  return { repo, pitched };
}

function seedPosts(store: Store, remoteUrl: string | null = null) {
  const { repo, pitched } = seed(store, ['reddit', 'hn', 'x'], remoteUrl);
  const campaign = store.keepCampaign(pitched.id);
  const [reddit, hn, x] = store.listPosts(campaign.id);
  return { repo, campaign, reddit, hn, x };
}

test('GET /api/state returns the state', async (t) => {
  const { store, call } = await start(t, { root: tempDir(t) });
  seed(store);
  const reply = await call('GET', '/api/state');
  assert.equal(reply.status, 200);
  assert.equal(reply.data.repos[0].name, 'clamshell');
  assert.deepEqual(reply.data.views, []);
});

test('state lists the view folders', async (t) => {
  const root = tempDir(t);
  write(join(root, 'views', 'plain', 'index.js'));
  write(join(root, 'views', 'other', 'index.js'));
  write(join(root, 'views', 'empty', 'theme.css'));
  write(join(root, 'views', 'README.md'));
  const { call } = await start(t, { root });
  assert.deepEqual((await call('GET', '/api/state')).data.views, ['other', 'plain']);
});

test('events sends a change after a write', async (t) => {
  const { store, port } = await start(t);
  let received = '';
  const response = await new Promise<http.IncomingMessage>((done, fail) => {
    http.get({ host: '127.0.0.1', port, path: '/api/events' }, done).on('error', fail);
  });
  assert.equal(response.headers['content-type'], 'text/event-stream');
  response.setEncoding('utf8');
  response.on('data', (chunk) => { received += chunk; });

  const { repo } = seed(store);
  store.removeRepo(repo.id);
  await new Promise((done) => setTimeout(done, 350));
  assert.equal(received.match(/^event: change$/gm)?.length, 1);
  response.destroy();
});

test('GET /api/scan lists repos and marks the added ones', async (t) => {
  const dir = tempDir(t);
  const one = gitRepo(dir, 'one');
  gitRepo(dir, 'two');
  const { call } = await start(t);
  await call('POST', '/api/repos', { body: { paths: [one] } });

  const reply = await call('GET', `/api/scan?dir=${encodeURIComponent(dir)}`);
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.data.map((r: any) => [r.name, r.added]), [['one', true], ['two', false]]);

  const missing = await call('GET', `/api/scan?dir=${encodeURIComponent(join(dir, 'nope'))}`);
  assert.equal(missing.status, 400);
  assert.equal(missing.data.error, `No folder at ${join(dir, 'nope')}`);
  assert.equal((await call('GET', '/api/scan')).status, 400);
});

test('POST /api/repos adds repos and one Launch pitch for a launch video', async (t) => {
  const dir = tempDir(t);
  const video = gitRepo(dir, 'video');
  write(join(video, 'README.md'), 'Shut the lid and keep working\n');
  write(join(video, 'brag-output', 'brag.mp4'));
  const plain = gitRepo(dir, 'plain');
  const { store, call } = await start(t);

  const reply = await call('POST', '/api/repos', { body: { paths: [video, plain] } });
  assert.equal(reply.status, 200);
  await call('POST', '/api/repos', { body: { paths: [video] } });

  const [first, second] = store.listRepos();
  assert.equal(store.listRepos().length, 2);
  assert.deepEqual(
    store.listCampaigns(first.id).map((c) => [c.name, c.kind, c.platforms, c.gist, c.evidence]),
    [['Launch', 'launch', ['reddit', 'hn', 'x'], 'Shut the lid and keep working', 'brag-output/brag.mp4']],
  );
  assert.deepEqual(store.listCampaigns(second.id), []);
});

test('a repo that is already tracked gets no second Launch pitch', async (t) => {
  const dir = gitRepo(tempDir(t), 'video');
  write(join(dir, 'brag-output', 'brag.mp4'));
  const { store, call } = await start(t);
  await call('POST', '/api/repos', { body: { paths: [dir] } });
  const [repo] = store.listRepos();
  const [launch] = store.listCampaigns(repo.id);
  store.rejectCampaign(launch.id, null);
  const again = process.platform === 'win32' ? dir.toUpperCase() : dir;
  await call('POST', '/api/repos', { body: { paths: [again, `${dir}/`] } });
  assert.equal(store.listRepos().length, 1);
  assert.equal(store.listCampaigns(repo.id).length, 1);
});

test('POST /api/repos checks every path before adding any', async (t) => {
  const dir = tempDir(t);
  const good = gitRepo(dir, 'good');
  const bad = join(dir, 'not a repo');
  mkdirSync(bad);
  const { store, call } = await start(t);

  const reply = await call('POST', '/api/repos', { body: { paths: [good, bad] } });
  assert.equal(reply.status, 400);
  assert.equal(reply.data.error, `${bad} is not a git repo`);
  assert.equal((await call('POST', '/api/repos', { body: { paths: ['.'] } })).status, 400);
  assert.equal((await call('POST', '/api/repos', { body: { paths: [] } })).status, 400);
  assert.equal((await call('POST', '/api/repos', { body: {} })).status, 400);
  assert.deepEqual(store.listRepos(), []);
});

test('DELETE /api/repos/:id stops tracking and leaves the folder', async (t) => {
  const dir = gitRepo(tempDir(t), 'kept');
  const { store, call } = await start(t);
  await call('POST', '/api/repos', { body: { paths: [dir] } });
  const [repo] = store.listRepos();

  assert.equal((await call('DELETE', `/api/repos/${repo.id}`)).status, 200);
  assert.deepEqual(store.listRepos(), []);
  execFileSync('git', ['rev-parse', '--git-dir'], { cwd: dir, stdio: 'ignore' });
  assert.equal((await call('DELETE', `/api/repos/${repo.id}`)).status, 404);
});

test('POST /api/repos/:id/pitch queues a pitch job', async (t) => {
  const { store, call, jobs } = await start(t);
  const { repo } = seed(store);
  assert.equal((await call('POST', `/api/repos/${repo.id}/pitch`)).status, 200);
  assert.partialDeepStrictEqual(store.listJobs()[0], { kind: 'pitch', repoId: repo.id, status: 'queued' });
  assert.equal(jobs(), 1);
  assert.equal((await call('POST', '/api/repos/99/pitch')).status, 404);
});

test('POST /api/repos/:id/reveal opens a media file', async (t) => {
  const opened: string[] = [];
  const { store, call } = await start(t, { reveal: (file) => opened.push(file) });
  const { repo } = seed(store);
  const reply = await call('POST', `/api/repos/${repo.id}/reveal`, { body: { file: 'docs/demo.gif' } });
  assert.equal(reply.status, 200);
  assert.deepEqual(opened, [join(repo.path, 'docs', 'demo.gif')]);
  assert.equal((await call('POST', '/api/repos/99/reveal', { body: { file: 'a' } })).status, 404);
});

test('reveal refuses a file that is not in the media list', async (t) => {
  const opened: string[] = [];
  const { store, call } = await start(t, { reveal: (file) => opened.push(file) });
  const { repo } = seed(store);
  for (const body of [{ file: '../secret.png' }, { file: 'docs/other.gif' }, {}]) {
    assert.equal((await call('POST', `/api/repos/${repo.id}/reveal`, { body })).status, 400);
  }
  assert.deepEqual(opened, []);
});

test('POST /api/campaigns/:id/keep keeps it and queues a draft job', async (t) => {
  const { store, call, jobs } = await start(t);
  const { pitched } = seed(store);
  assert.equal((await call('POST', `/api/campaigns/${pitched.id}/keep`)).status, 200);
  assert.equal(store.getCampaign(pitched.id)!.status, 'kept');
  assert.partialDeepStrictEqual(store.listJobs()[0], { kind: 'draft', campaignId: pitched.id });
  assert.equal(jobs(), 1);
  assert.equal((await call('POST', '/api/campaigns/99/keep')).status, 404);
});

test('POST /api/campaigns/:id/reject rejects it', async (t) => {
  const { store, call } = await start(t);
  const { repo, pitched } = seed(store);
  const reply = await call('POST', `/api/campaigns/${pitched.id}/reject`, { body: { reason: 'dull' } });
  assert.equal(reply.status, 200);
  assert.partialDeepStrictEqual(store.getCampaign(pitched.id), { status: 'rejected', rejectReason: 'dull' });
  assert.equal((await call('POST', `/api/campaigns/${pitched.id}/reject`)).status, 200);
  assert.equal(store.getCampaign(pitched.id)!.rejectReason, null);

  const [other] = store.addPitches(repo.id, [{ name: 'B', gist: 'g', evidence: 'e', platforms: ['x'] }]);
  store.keepCampaign(other.id);
  assert.equal((await call('POST', `/api/campaigns/${other.id}/reject`)).status, 409);
  assert.equal((await call('POST', '/api/campaigns/99/reject')).status, 404);
});

test('POST /api/campaigns/:id/draft queues a draft job again', async (t) => {
  const { store, call, jobs } = await start(t);
  const { pitched } = seed(store);
  assert.equal((await call('POST', `/api/campaigns/${pitched.id}/draft`)).status, 409);
  store.keepCampaign(pitched.id);
  assert.equal((await call('POST', `/api/campaigns/${pitched.id}/draft`)).status, 200);
  assert.partialDeepStrictEqual(store.listJobs()[0], { kind: 'draft', campaignId: pitched.id });
  assert.equal(jobs(), 1);
  assert.equal((await call('POST', '/api/campaigns/99/draft')).status, 404);
});

test('PATCH /api/posts/:id saves edits until it is posted', async (t) => {
  const { store, call } = await start(t);
  const { reddit } = seedPosts(store);
  const path = `/api/posts/${reddit.id}`;
  assert.equal((await call('PATCH', path, { body: { title: 'T', subreddit: 'windows' } })).status, 200);
  await call('PATCH', path, { body: { body: 'B' } });
  assert.partialDeepStrictEqual(store.getPost(reddit.id), { title: 'T', body: 'B', subreddit: 'windows' });
  assert.equal((await call('PATCH', path, { body: { title: 3 } })).status, 400);

  store.markPosted(reddit.id, { url: 'https://www.reddit.com/comments/a', externalId: 'a' });
  assert.equal((await call('PATCH', path, { body: { title: 'new' } })).status, 409);
  assert.equal(store.getPost(reddit.id)!.title, 'T');
  assert.equal((await call('PATCH', '/api/posts/99', { body: {} })).status, 404);
});

test('POST /api/posts/:id/open returns the link and the clipboard text', async (t) => {
  const { store, call } = await start(t);
  const { reddit, hn } = seedPosts(store, 'https://github.com/dan/clamshell');
  const open = (id: number) => call('POST', `/api/posts/${id}/open`);
  assert.equal((await open(reddit.id)).status, 409);

  store.markReady(reddit.id, { title: 'T', body: 'B', note: null });
  const reply = await open(reddit.id);
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.data, {
    url: 'https://www.reddit.com/submit?type=TEXT&title=T&text=B', clipboard: 'B',
  });
  assert.notEqual(store.getPost(reddit.id)!.openedAt, null);

  store.markReady(hn.id, { title: '  ', body: '', note: null });
  const untitled = await open(hn.id);
  assert.deepEqual([untitled.status, untitled.data.error], [400, 'Write a title first']);
  assert.equal(store.getPost(hn.id)!.openedAt, null);
  assert.equal((await open(99)).status, 404);
});

test('POST /api/posts/:id/posted saves the link', async (t) => {
  const { store, call } = await start(t);
  const { repo, reddit, hn, x } = seedPosts(store);
  const send = (id: number, url: unknown) => call('POST', `/api/posts/${id}/posted`, { body: { url } });

  const wrong = await send(reddit.id, 'https://x.com/dan/status/1');
  assert.deepEqual([wrong.status, wrong.data.error], [400, 'That link is not a post on Reddit']);
  assert.equal((await send(hn.id, 'nonsense')).data.error, 'That link is not a post on HN');
  assert.equal((await send(x.id, 5)).data.error, 'That link is not a post on X');

  assert.equal((await send(reddit.id, 'old.reddit.com/r/windows/comments/AbC/x/')).status, 200);
  assert.partialDeepStrictEqual(store.getPost(reddit.id), {
    status: 'posted', url: 'https://www.reddit.com/comments/abc', externalId: 'abc',
  });

  const [pitched] = store.addPitches(repo.id, [{ name: 'B', gist: 'g', evidence: 'e', platforms: ['reddit'] }]);
  const [other] = store.listPosts(store.keepCampaign(pitched.id).id);
  const taken = await send(other.id, 'https://redd.it/abc');
  assert.deepEqual([taken.status, taken.data.error], [409, `Post ${reddit.id} already has that link`]);
  assert.equal((await send(99, 'https://redd.it/abc')).status, 404);
});

test('GET and PUT /api/settings persist config, mask the tinker key, and reload live settings', async (t) => {
  const root = tempDir(t);
  const dataDir = join(root, 'data');
  const liveConfig: Config = {
    port: 4747,
    dataDir,
    claudeModel: null,
    cooldownHours: { hn: 72, reddit: 168, x: 12 },
    staleHours: 48,
    humanizer: { command: null, url: null, tinker: null },
  };
  const { call } = await start(t, { root, config: liveConfig });

  const initial = await call('GET', '/api/settings');
  assert.equal(initial.status, 200);
  assert.equal(initial.data.config.port, 4747);
  assert.equal(initial.data.tinkerKey.configured, false);
  assert.match(initial.data.defaults.tinker.model, /Inkling-2-Mini/);

  const saved = await call('PUT', '/api/settings', {
    body: {
      config: {
        port: 4747,
        dataDir: 'data',
        claudeModel: 'sonnet',
        cooldownHours: { hn: 24, reddit: 48, x: 6 },
        staleHours: 12,
        humanizer: { command: null, url: null, tinker: {} },
      },
      tinkerApiKey: 'tk-live-secret-5678',
    },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.restartRequired, false);
  assert.deepEqual(saved.data.tinkerKey, { configured: true, source: 'saved', hint: '••••5678' });
  assert.equal(JSON.stringify(saved.data).includes('tk-live-secret-5678'), false);
  assert.equal(liveConfig.claudeModel, 'sonnet');
  assert.equal(liveConfig.staleHours, 12);
  assert.ok(liveConfig.humanizer.tinker);

  const cleared = await call('PUT', '/api/settings', {
    body: {
      config: {
        port: 4848,
        dataDir: 'data',
        claudeModel: 'sonnet',
        cooldownHours: { hn: 24, reddit: 48, x: 6 },
        staleHours: 12,
        humanizer: { command: null, url: null, tinker: {} },
      },
      clearTinkerApiKey: true,
    },
  });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.data.restartRequired, true);
  assert.deepEqual(cleared.data.tinkerKey, { configured: false, source: null, hint: null });
});

test('/mcp is passed to the handler with its body unread', async (t) => {
  const { call } = await start(t, {
    mcp: async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      res.writeHead(200, { 'content-type': 'application/json' }).end(body);
    },
  });
  const reply = await call('POST', '/mcp', { body: { hello: 1 } });
  assert.deepEqual([reply.status, reply.data], [200, { hello: 1 }]);
  assert.equal((await call('POST', '/mcp', { raw: 'a', headers: { 'content-type': 'text/plain' } })).status, 400);
  assert.equal((await call('POST', '/mcp', { raw: ' '.repeat(1024 * 1024 + 1) })).status, 400);
});

test('/mcp and unknown routes give 404', async (t) => {
  const { call } = await start(t);
  for (const [method, path] of [
    ['POST', '/mcp'], ['GET', '/nope'], ['POST','/api/state'], ['POST', '/api/repos/x/pitch'],
  ]) {
    const reply = await call(method, path);
    assert.equal(reply.status, 404, `${method} ${path}`);
    assert.equal(typeof reply.data.error, 'string');
  }
});

test('serves the page, the client, views and the three libraries', async (t) => {
  const { call } = await start(t);
  const page = await call('GET', '/');
  assert.deepEqual([page.status, page.type], [200, 'text/html; charset=utf-8']);
  assert.match(page.text, /importmap/);
  for (const path of ['/web/client.js', '/lib/preact.js', '/lib/preact-hooks.js', '/lib/htm.js']) {
    const reply = await call('GET', path);
    assert.deepEqual([reply.status, reply.type], [200, 'text/javascript; charset=utf-8'], path);
  }
  assert.equal((await call('GET', '/lib/zod.js')).status, 404);

  const root = tempDir(t);
  write(join(root, 'views', 'plain', 'theme.css'), 'body {}');
  const other = await start(t, { root });
  const css = await other.call('GET', '/views/plain/theme.css');
  assert.deepEqual([css.status, css.type, css.text], [200, 'text/css; charset=utf-8', 'body {}']);
});

test('does not serve files outside its folders', async (t) => {
  const root = tempDir(t);
  write(join(root, 'package.json'), '{}');
  write(join(root, 'web', 'index.html'));
  write(join(root, 'views', 'plain', 'index.js'));
  const { call } = await start(t, { root });
  for (const path of [
    '/views/..%2f..%2fpackage.json', '/web/%2e%2e/package.json', '/views/..%2fpackage.json',
    '/web/..%5cpackage.json', '/views/plain', '/web/', '/web/%', '/web/%00', '/package.json',
    '/web/index.html/x', '/web/a%3F%2A%3C', `/web/${'a'.repeat(5000)}`,
  ]) {
    assert.equal((await call('GET', path)).status, 404, path);
  }
});

test('rejects a foreign Host', async (t) => {
  const { call, port } = await start(t);
  const get = (host: string) => call('GET', '/api/state', { headers: { host } });
  assert.equal((await get('evil.example')).status, 403);
  assert.equal((await get(`evil.example:${port}`)).status, 403);
  assert.equal((await get('localhost:1')).status, 403);
  assert.equal((await get(`localhost:${port}`)).status, 200);
});

test('rejects a foreign Origin', async (t) => {
  const { call, port } = await start(t);
  const get = (origin: string) => call('GET', '/api/state', { headers: { origin } });
  assert.equal((await get('https://evil.example')).status, 403);
  assert.equal((await get('null')).status, 403);
  assert.equal((await get(`https://localhost:${port}`)).status, 403);
  assert.equal((await get(`http://localhost:${port}`)).status, 200);
  assert.equal((await get(`http://127.0.0.1:${port}`)).status, 200);
});

test('rejects chrome-extension on /api/repos', async (t) => {
  const { call } = await start(t);
  const headers = { origin: 'chrome-extension://abc' };
  assert.equal((await call('POST', '/api/repos', { body: { paths: [] }, headers })).status, 403);
  assert.equal((await call('GET', '/api/state', { headers })).status, 403);
  assert.equal((await call('GET', '/api/watch', { headers })).status, 200);
  assert.equal((await call('POST', '/api/observe', { body: { items: [] }, headers })).status, 200);
});

test('rejects a POST that is not JSON', async (t) => {
  const { store, call } = await start(t);
  const { pitched } = seed(store);
  const reply = await call('POST', `/api/campaigns/${pitched.id}/reject`, {
    raw: 'reason=x', headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  assert.equal(reply.status, 400);
  assert.equal(store.getCampaign(pitched.id)!.status, 'pitched');
});

test('broken JSON gives 400', async (t) => {
  const { call } = await start(t);
  const reply = await call('POST', '/api/repos', { raw: '{"paths": [' });
  assert.deepEqual([reply.status, reply.data.error], [400, 'That is not valid JSON']);
});

test('a body over 1 MB gives 400', async (t) => {
  const { call } = await start(t);
  const reply = await call('POST', '/api/repos', { raw: `{"paths":["${'a'.repeat(1024 * 1024)}"]}` });
  assert.deepEqual([reply.status, reply.data.error], [400, 'That request is too big']);
});

function chunked(port: number, path: string, parts: string[]) {
  return new Promise<{ status: number; error: string }>((done, fail) => {
    const request = http.request(
      {
        host: '127.0.0.1', port, method: 'POST', path,
        headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
      },
      async (response) => {
        const text = (await response.toArray()).join('');
        done({ status: response.statusCode!, error: JSON.parse(text).error });
      },
    );
    request.on('error', fail);
    for (const part of parts) request.write(part);
    request.end();
  });
}

test('a chunked body over 1 MB gives 400', async (t) => {
  const { port } = await start(t);
  const reply = await chunked(port, '/api/repos', ['{"paths":["', 'a'.repeat(1024 * 1024), '"]}']);
  assert.deepEqual(reply, { status: 400, error: 'That request is too big' });
});

test('/mcp refuses a body without a length', async (t) => {
  let calls = 0;
  const { port } = await start(t, { mcp: async (_, res) => { calls++; res.end('{}'); } });
  assert.deepEqual(await chunked(port, '/mcp', ['{}']), { status: 400, error: 'Send a content length' });
  assert.equal(calls, 0);
});

test('another website cannot reach the API, even without an Origin', async (t) => {
  const { call } = await start(t);
  const get = async (path: string, site: string) =>
    (await call('GET', path, { headers: { 'sec-fetch-site': site } })).status;
  const scan = `/api/scan?dir=${encodeURIComponent(tempDir(t))}`;
  for (const site of ['cross-site', 'same-site']) {
    assert.equal(await get(scan, site), 403);
    assert.equal(await get('/api/state', site), 403);
    assert.equal(await get('/mcp', site), 403);
    // Following a link to the app from another site is fine. The extension names itself in Origin.
    assert.equal(await get('/', site), 200);
    assert.equal(await get('/api/watch', site), 200);
  }
  assert.equal(await get(scan, 'same-origin'), 200);
  assert.equal(await get(scan, 'none'), 200);
});

test('the page cannot be put in a frame', async (t) => {
  const { port } = await start(t);
  const response = await fetch(`http://127.0.0.1:${port}/`);
  await response.text();
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
});

test('keeping a campaign twice queues one draft job', async (t) => {
  const { store, call } = await start(t);
  const { pitched } = seed(store);
  const draftJobs = () => store.listJobs().filter((job) => job.campaignId === pitched.id).length;
  await call('POST', `/api/campaigns/${pitched.id}/keep`);
  for (const job of store.listJobs()) store.setJob(job.id, { status: 'done' });
  const before = draftJobs();
  assert.equal(before, 1);
  assert.equal((await call('POST', `/api/campaigns/${pitched.id}/keep`)).status, 200);
  assert.equal(draftJobs(), before);
});

test('a closed event stream stops listening to the store', async (t) => {
  const { store, port } = await start(t);
  let listening = 0;
  let stopped: () => void = () => {};
  const gone = new Promise<void>((done) => { stopped = done; });
  const onChange = store.onChange.bind(store);
  store.onChange = (fn) => {
    const stop = onChange(fn);
    listening++;
    return () => {
      stop();
      listening--;
      stopped();
    };
  };
  const abort = new AbortController();
  await fetch(`http://127.0.0.1:${port}/api/events`, { signal: abort.signal });
  assert.equal(listening, 1);
  abort.abort();
  await gone;
  assert.equal(listening, 0);
});

test('pitching picks up a video and a remote that came after the repo was added', async (t) => {
  const dir = gitRepo(tempDir(t), 'later');
  const { store, call } = await start(t);
  await call('POST', '/api/repos', { body: { paths: [dir] } });
  const [{ id }] = store.listRepos();
  store.updateRepo(id, { summary: 'From Claude' });
  const pitch = () => call('POST', `/api/repos/${id}/pitch`);
  await pitch();
  assert.deepEqual(store.listCampaigns(id), []);

  write(join(dir, 'brag-output', 'brag.mp4'));
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/a/b.git'], { cwd: dir });
  await pitch();
  assert.partialDeepStrictEqual(store.getRepo(id), {
    name: 'later', summary: 'From Claude', remoteUrl: 'https://github.com/a/b', media: ['brag-output/brag.mp4'],
  });
  const [launch] = store.listCampaigns(id);
  assert.deepEqual([launch.kind, launch.evidence], ['launch', 'brag-output/brag.mp4']);

  store.rejectCampaign(launch.id, null);
  await pitch();
  assert.equal(store.listCampaigns(id).length, 1);

  // Git refuses to work in a repo with a broken config.
  writeFileSync(join(dir, '.git', 'config'), '[broken');
  rmSync(join(dir, 'brag-output'), { recursive: true });
  await pitch();
  assert.partialDeepStrictEqual(store.getRepo(id), {
    remoteUrl: 'https://github.com/a/b', media: ['brag-output/brag.mp4'],
  });

  rmSync(dir, { recursive: true, force: true });
  await pitch();
  assert.equal(store.getRepo(id)!.media.length, 1);
});

test('events tell the page to look again as time passes', { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { port } = await start(t);
  const seen = await new Promise<string>((done, fail) => {
    const request = http.get({ host: '127.0.0.1', port, path: '/api/events' }, (response) => {
      let text = '';
      response.on('data', (chunk) => {
        text += chunk;
        if (text.includes('event: change')) {
          request.destroy();
          done(text);
        } else t.mock.timers.tick(60_000);
      });
    });
    request.on('error', fail);
  });
  assert.match(seen, /^event: change$/m);
});
