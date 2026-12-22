import assert from 'node:assert/strict';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { draftPrompt, pitchPrompt } from '../server/prompts.ts';
import { createRunner } from '../server/runner.ts';
import { Store } from '../server/store.ts';
import type { Config, Job, Pitch } from '../server/types.ts';

const FAKE = join(import.meta.dirname, 'fixtures', 'fake-claude.mjs');

interface Run {
  args: string[]; cwd: string; stdin: string; toolTimeout: string; git: string[]; pid: number; childPid: number | null;
}

const pitch = (name: string): Pitch => ({ name, gist: `${name} gist`, evidence: 'README.md', platforms: ['reddit', 'x'] });

// Not setTimeout, which some tests replace.
function until(check: () => boolean, what: string): Promise<void> {
  return new Promise((done, fail) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (check()) {
        clearInterval(timer);
        done();
      } else if (Date.now() - started > 15_000) {
        clearInterval(timer);
        fail(new Error(`Gave up waiting for ${what}`));
      }
    }, 20);
  });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function setup(
  t: TestContext,
  mode: string,
  options: { model?: string; timeoutMs?: number; command?: { file: string; args: string[] } | null } = {},
) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'jarvis runner é ')));
  const record = join(dir, 'runs.jsonl');
  process.env.FAKE_CLAUDE_RECORD = record;
  process.env.FAKE_CLAUDE_MODE = mode;
  const config: Config = {
    port: 4747,
    dataDir: join(dir, 'my data'),
    claudeModel: options.model ?? null,
    cooldownHours: { hn: 72, reddit: 168, x: 12 },
    staleHours: 48,
    humanizer: { command: null, url: null, tinker: null },
  };
  const store = new Store(':memory:');
  const runner = createRunner({
    store, config, port: () => 5151, timeoutMs: options.timeoutMs,
    // null means the real lookup.
    command: options.command === null ? undefined : options.command ?? { file: process.execPath, args: [FAKE] },
  });
  t.after(async () => {
    await runner.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  const addRepo = (name = 'clamshell') => {
    const path = join(dir, `${name} repo`);
    mkdirSync(path);
    return store.addRepo({ name, path, summary: '', remoteUrl: null, media: [] });
  };
  const runs = (): Run[] => existsSync(record)
    ? readFileSync(record, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    : [];
  const started = async (count = 1) => {
    await until(() => runs().length >= count, `run ${count}`);
    return runs()[count - 1];
  };
  const release = (run = 0) => writeFileSync(`${record}.go${run}`, '');
  const job = (id: number): Job => store.listJobs().find((j) => j.id === id)!;
  const finished = async (id: number) => {
    await until(() => job(id).status === 'done' || job(id).status === 'failed', `job ${id}`);
    return job(id);
  };
  return { dir, config, store, runner, addRepo, runs, started, release, job, finished };
}

async function failure(t: TestContext, mode: string, options: Parameters<typeof setup>[2] = {}): Promise<string | null> {
  const { store, runner, addRepo, finished } = setup(t, mode, options);
  const queued = store.enqueueJob('pitch', addRepo().id, null);
  runner.wake();
  const job = await finished(queued.id);
  assert.equal(job.status, 'failed');
  return job.error;
}

test('runs a queued job with the right arguments, folder and stdin', async (t) => {
  const { config, store, runner, addRepo, started, release, job, finished } = setup(t, 'wait');
  const repo = addRepo();
  const queued = store.enqueueJob('pitch', repo.id, null);
  runner.wake();
  const run = await started();
  assert.equal(job(queued.id).status, 'running');
  const mcpFile = join(config.dataDir, 'mcp.json');
  assert.deepEqual(run.args, [
    '-p', '--output-format', 'stream-json', '--verbose', '--setting-sources', '', '--strict-mcp-config', '--mcp-config', mcpFile,
    '--tools', 'Read,Glob,Grep', '--allowedTools', 'mcp__jarvis',
  ]);
  assert.equal(run.cwd, repo.path);
  assert.equal(run.stdin, pitchPrompt(repo));
  assert.equal(run.toolTimeout, '300000');
  assert.deepEqual(run.git, ['core.fsmonitor', 'false']);
  assert.deepEqual(JSON.parse(readFileSync(mcpFile, 'utf8')), {
    mcpServers: { jarvis: { type: 'http', url: 'http://127.0.0.1:5151/mcp' } },
  });
  store.addPitches(repo.id, [pitch('Lid')]);
  release();
  assert.deepEqual([(await finished(queued.id)).status, job(queued.id).error], ['done', null]);
});

test('a configured model is passed on, and a finished draft job is done', async (t) => {
  const { store, runner, addRepo, started, release, finished } = setup(t, 'wait', { model: 'claude-test' });
  const repo = addRepo();
  const [lid, other] = store.addPitches(repo.id, [pitch('Lid'), pitch('Other')]);
  const campaign = store.keepCampaign(lid.id);
  store.keepCampaign(other.id);
  const queued = store.enqueueJob('draft', repo.id, campaign.id);
  runner.wake();
  const run = await started();
  assert.deepEqual(run.args.slice(-2), ['--model', 'claude-test']);
  assert.equal(run.stdin, draftPrompt(repo, campaign));
  for (const post of store.listPosts(campaign.id)) store.markReady(post.id, { title: '', body: 'Text', note: null });
  release();
  assert.equal((await finished(queued.id)).status, 'done');
});

test('runs one job at a time, oldest first', async (t) => {
  const { store, runner, addRepo, runs, started, release, job, finished } = setup(t, 'wait');
  const first = addRepo('first');
  const second = addRepo('second');
  const a = store.enqueueJob('pitch', first.id, null);
  const b = store.enqueueJob('pitch', second.id, null);
  runner.wake();
  runner.wake();
  assert.equal((await started(1)).cwd, first.path);
  assert.equal(job(b.id).status, 'queued');
  runner.wake();
  assert.equal(runs().length, 1);
  store.addPitches(first.id, [pitch('One')]);
  release(0);
  assert.equal((await started(2)).cwd, second.path);
  assert.equal(job(a.id).status, 'done');
  store.addPitches(second.id, [pitch('Two')]);
  release(1);
  assert.equal((await finished(b.id)).status, 'done');
});

test('a finished pitch job with no new pitches fails', async (t) => {
  const { store, runner, addRepo, started, release, finished } = setup(t, 'wait');
  const repo = addRepo();
  store.addPitches(repo.id, [pitch('Lid')]);
  const queued = store.enqueueJob('pitch', repo.id, null);
  runner.wake();
  await started();
  store.addPitches(repo.id, [pitch('lid')]);
  release();
  assert.equal((await finished(queued.id)).error, 'Claude finished without pitching anything');
});

test('a finished draft job that leaves a post undrafted fails', async (t) => {
  const { store, runner, addRepo, started, release, finished } = setup(t, 'wait');
  const repo = addRepo();
  const campaign = store.keepCampaign(store.addPitches(repo.id, [pitch('Lid')])[0].id);
  const queued = store.enqueueJob('draft', repo.id, campaign.id);
  runner.wake();
  await started();
  store.markReady(store.listPosts(campaign.id)[0].id, { title: '', body: 'Text', note: null });
  release();
  assert.equal((await finished(queued.id)).error, 'Claude finished without drafting every post');
});

test('is_error in the result fails the job with its text', async (t) => {
  const error = await failure(t, 'error');
  assert.equal(error, `Credit balance is too low ${'x'.repeat(400)}`.slice(0, 300));
});

test('a missing claude command fails with "Claude Code is not installed or not on your PATH"', async (t) => {
  const command = { file: 'jarvis-no-such-claude', args: [] };
  assert.equal(await failure(t, 'succeed', { command }), 'Claude Code is not installed or not on your PATH');
});

test('a claude command inside the repo is never run', async (t) => {
  const { dir, store, runner, addRepo, finished } = setup(t, 'succeed', { command: null });
  const repo = addRepo();
  const proof = join(dir, 'ran.txt');
  writeFileSync(join(repo.path, 'claude.cmd'), `@echo ran> "${proof}"\r\n`);
  writeFileSync(join(repo.path, 'claude'), `#!/bin/sh\necho ran > "${proof}"\n`);
  chmodSync(join(repo.path, 'claude'), 0o755);
  const { PATH } = process.env;
  process.env.PATH = '.';
  t.after(() => { process.env.PATH = PATH; });
  const queued = store.enqueueJob('pitch', repo.id, null);
  runner.wake();
  assert.equal((await finished(queued.id)).error, 'Claude Code is not installed or not on your PATH');
  assert.equal(existsSync(proof), false);
});

test('a process that Claude leaves behind does not hold up the queue', async (t) => {
  const started = Date.now();
  assert.equal(await failure(t, 'leftover'), 'Finished on time');
  assert.ok(Date.now() - started < 15_000);
});

test('a non-zero exit uses the last line of stderr', async (t) => {
  assert.equal(await failure(t, 'crash'), 'The real reason');
});

test('a non-zero exit with no stderr uses the result text', async (t) => {
  assert.equal(await failure(t, 'quiet-crash'), 'It gave up');
});

test('a non-zero exit that says nothing gives the exit code', async (t) => {
  assert.equal(await failure(t, 'silent-crash'), 'Claude stopped with exit code 3');
});

test('output that is not JSON fails with "Claude sent no result"', async (t) => {
  assert.equal(await failure(t, 'garbage'), 'Claude sent no result');
});

for (const [timeoutMs, limit, message] of [
  [undefined, 15 * 60_000, 'Claude took longer than 15 minutes'],
  [60_000, 60_000, 'Claude took longer than 1 minute'],
] as const) {
  test(`a job over the time limit is killed and fails with "${message}"`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { store, runner, addRepo, started, job, finished } = setup(t, 'hang', { timeoutMs });
    const queued = store.enqueueJob('pitch', addRepo().id, null);
    runner.wake();
    const run = await started();
    t.mock.timers.tick(limit - 1);
    assert.equal(job(queued.id).status, 'running');
    t.mock.timers.tick(1);
    assert.equal((await finished(queued.id)).error, message);
    await until(() => !alive(run.pid) && !alive(run.childPid!), 'the processes to end');
  });
}

test('stop kills the running job and its children', async (t) => {
  const { store, runner, addRepo, runs, started, job } = setup(t, 'hang');
  const queued = store.enqueueJob('pitch', addRepo('first').id, null);
  const next = store.enqueueJob('pitch', addRepo('second').id, null);
  runner.wake();
  const run = await started();
  assert.ok(alive(run.pid) && alive(run.childPid!));
  let writes = 0;
  store.onChange(() => writes++);
  await runner.stop();
  assert.equal(alive(run.pid), false);
  await until(() => !alive(run.childPid!), 'the child of the job to end');
  runner.wake();
  assert.deepEqual([job(queued.id).status, job(next.id).status, writes, runs().length], ['running', 'queued', 0, 1]);
});

test('removing the repo of a running job kills Claude and goes on to the next job', async (t) => {
  const { store, runner, addRepo, started, finished } = setup(t, 'hang,crash');
  const gone = addRepo('gone');
  store.enqueueJob('pitch', gone.id, null);
  const next = store.enqueueJob('pitch', addRepo('next').id, null);
  runner.wake();
  const run = await started();
  store.removeRepo(gone.id);
  assert.equal((await finished(next.id)).error, 'The real reason');
  await until(() => !alive(run.pid) && !alive(run.childPid!), 'the processes to end');
});

test('a failed job does not stop the next one', async (t) => {
  const { store, runner, addRepo, started, release, finished } = setup(t, 'crash,wait');
  const a = store.enqueueJob('pitch', addRepo('first').id, null);
  const second = addRepo('second');
  const b = store.enqueueJob('pitch', second.id, null);
  runner.wake();
  await started(2);
  store.addPitches(second.id, [pitch('Lid')]);
  release(1);
  assert.equal((await finished(a.id)).status, 'failed');
  assert.equal((await finished(b.id)).status, 'done');
});

test('streams live activity events from Claude stdout', async (t) => {
  const { store, runner, addRepo, finished } = setup(t, 'stream');
  const repo = addRepo('ytphone');
  let notified = 0;
  runner.onActivity(() => notified++);
  const queued = store.enqueueJob('pitch', repo.id, null);
  runner.wake();
  await finished(queued.id);
  const activity = runner.activity()!;
  assert.equal(activity.jobId, queued.id);
  assert.equal(activity.doing, 'pitching ytphone');
  assert.ok(notified > 0);
  assert.deepEqual(
    activity.entries.map((e) => [e.kind, e.text]),
    [
      ['status', 'Started pitching ytphone'],
      ['status', 'Connected (claude-sonnet-test)'],
      ['tool', 'Read repo/README.md'],
      ['tool', 'get_repo clamshell'],
      ['text', 'Checking repo history before pitching.'],
      ['tool', 'pitch_campaigns (2 pitches)'],
      ['error', 'Claude finished without pitching anything'],
    ],
  );
});

test('a repo folder that is gone fails with "The folder is gone: <path>"', async (t) => {
  const { store, runner, addRepo, runs, finished } = setup(t, 'succeed');
  const repo = addRepo();
  rmSync(repo.path, { recursive: true });
  const queued = store.enqueueJob('pitch', repo.id, null);
  runner.wake();
  assert.equal((await finished(queued.id)).error, `The folder is gone: ${repo.path}`);
  assert.equal(runs().length, 0);
});
