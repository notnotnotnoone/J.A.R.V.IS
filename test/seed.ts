// A throwaway app with made-up data, for checking a view in a browser.
// Run: node test/seed.ts [full|empty|many]. Nothing here is picked up by `npm test`.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createApp } from '../server/http.ts';
import { readRepo } from '../server/repos.ts';
import { Store } from '../server/store.ts';
import type { Config, Platform, Repo } from '../server/types.ts';
import { listen } from './listen.ts';

export type Scenario = 'full' | 'empty' | 'many';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const SUMMARIES: Record<string, string> = {
  clamshell: 'Keeps your coding agent running with the laptop lid shut',
  flexrouter: 'Free LLM APIs behind one local endpoint',
  stash: 'Photograph your storage boxes, then ask what is in them',
  'agent-eta': 'Tells you how long your coding agent has left',
  studio0: '',
};

const MANY = [
  'clamshell', 'flexrouter', 'stash', 'agent-eta', 'studio0', 'a-rather-long-project-name', 'WWWWWWWWWWWWWWWWWW',
  'orbit', 'ledger', 'paperboy', 'quill', 'tide', 'moss', 'lantern', 'harbor',
];

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

export async function startSeeded(scenario: Scenario = 'full') {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis seed '));
  const projects = join(dir, 'projects');
  // How far in the past the store's clock is while old things are written.
  let back = 0;
  const store = new Store(join(dir, 'jarvis.db'), () => Date.now() - back);

  const names = scenario === 'many' ? MANY : Object.keys(SUMMARIES);
  for (const name of names) {
    const path = join(projects, name);
    write(join(path, 'README.md'), `# ${name}\n\n${SUMMARIES[name] ?? `Made-up project number ${name.length}`}\n`);
    if (name === 'clamshell') {
      write(join(path, 'brag-output', 'brag.mp4'), 'x');
      write(join(path, 'docs', 'demo.gif'), 'x');
    }
    execFileSync('git', ['init', '--quiet'], { cwd: path });
  }

  const add = (name: string): Repo => store.addRepo(readRepo(join(projects, name)));
  const keep = (repo: Repo, name: string, platforms: Platform[], kind: 'text' | 'launch' = 'text') => {
    const [pitched] = store.addPitches(repo.id, [
      { name, gist: `${name}: ${repo.summary}`, evidence: kind === 'launch' ? 'brag-output/brag.mp4' : 'README.md', platforms, kind },
    ]);
    const campaign = store.keepCampaign(pitched.id);
    return { campaign, posts: store.listPosts(campaign.id) };
  };
  const ready = (postId: number, title: string, body: string, subreddit: string | null = null) => {
    store.saveDraft(postId, {
      title, body, subreddit,
      facts: ['Runs on Windows, macOS and Linux', '41 commits in the last week', 'No account needed'],
      replies: [{ question: 'Does it drain the battery?', answer: 'Less than a browser tab' }],
    });
    store.markReady(postId, { title, body, note: null });
  };
  const posted = (postId: number, platform: Platform, age: number, score: number, views: number | null) => {
    back = age;
    ready(postId, 'Posted title', 'Posted body', platform === 'reddit' ? 'windows' : null);
    const url = {
      reddit: `https://www.reddit.com/comments/p${postId}`,
      hn: `https://news.ycombinator.com/item?id=${postId}`,
      x: `https://x.com/someone/status/${postId}`,
    }[platform];
    store.markPosted(postId, { url, externalId: `p${postId}` });
    store.addStat({ postId, score, comments: Math.round(score / 4), views, source: 'extension' });
    back = 0;
  };

  if (scenario === 'full') {
    const [clamshell, flexrouter, stash] = names.map(add);
    store.updateRepo(clamshell.id, { stars: 12 });

    const launch = keep(clamshell, 'Launch', ['hn', 'x'], 'launch');
    ready(launch.posts[0].id, '', '');
    posted(launch.posts[1].id, 'x', 4 * DAY, 14, 1400);
    const battery = keep(clamshell, 'Battery', ['reddit', 'x']);
    posted(battery.posts[0].id, 'reddit', 2 * DAY, 48, null);
    keep(clamshell, 'Hibernate', ['hn']);
    keep(clamshell, 'Freezing', ['reddit']);
    store.addPitches(clamshell.id, [
      { name: 'A terminal UI for a closed laptop', gist: 'What a screen is for when nobody can see it', evidence: 'src/ui.ts and 6 commits', platforms: ['reddit', 'x'] },
      { name: 'Battery check', gist: 'Letting the agent check its own battery', evidence: 'commit 4f2a1c', platforms: ['hn'] },
    ]);

    const free = keep(flexrouter, 'Launch', ['reddit', 'x']);
    ready(free.posts[0].id, 'All your free LLM keys in one place', 'I kept hitting rate limits.\n\nSo one local endpoint now tries each free key in turn.', 'LocalLLaMA');
    const failover = keep(flexrouter, 'Failover', ['hn']);
    const old = keep(flexrouter, 'Numbers', ['hn', 'x']);
    posted(old.posts[0].id, 'hn', DAY, 31, null);
    posted(old.posts[1].id, 'x', 5 * DAY, 9, 700);

    store.setJob(store.enqueueJob('draft', flexrouter.id, failover.campaign.id).id, { status: 'running' });
    store.setJob(store.enqueueJob('pitch', stash.id, null).id, { status: 'failed', error: 'Claude took too long to answer' });
  }

  if (scenario === 'many') {
    const repos = names.map(add);
    const own = keep(repos[2], 'Launch', ['reddit', 'hn', 'x']);
    ready(own.posts[0].id, 'Title', 'Body', 'selfhosted');
    for (const name of ['Battery life', 'Why boxes', 'Photo search', 'Offline first']) keep(repos[2], name, ['reddit', 'x']);
  }

  const config: Config = {
    port: 0,
    dataDir: dir,
    claudeModel: null,
    cooldownHours: { hn: 72, reddit: 168, x: 12 },
    staleHours: 48,
    humanizer: { command: null, url: null, tinker: null },
  };
  const revealed: string[] = [];
  const server = createApp({
    store, config, root: join(import.meta.dirname, '..'), onJob: () => {}, reveal: (file) => revealed.push(file),
  });
  await listen(server);
  const stop = () => {
    server.closeAllConnections();
    server.close();
  };
  const close = () => {
    stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, projects, store, revealed, stop, close };
}

if (process.argv[1] === import.meta.filename) {
  const app = await startSeeded(process.argv[2] as Scenario | undefined);
  console.log(`${app.url}\nProjects folder for Add repos: ${app.projects}`);
  process.on('SIGINT', () => {
    app.close();
    process.exit();
  });
}
