import { z } from 'zod';
import type { Store } from './store.ts';

const MINUTE = 60 * 1000;
const TICK = MINUTE;
const HN_EVERY = 10 * MINUTE;
const GITHUB_EVERY = 60 * MINUTE;
const HN_MAX_AGE = 30 * 24 * 60 * MINUTE;
const TIMEOUT = 10_000;
const HEADERS = { 'user-agent': 'jarvis-local', accept: 'application/json' };
const GITHUB_REPO = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)$/i;

const Count = z.number().int().min(0);
const HnItem = z.object({ points: Count, children: z.array(z.unknown()) });
const GitHubRepo = z.object({ stargazers_count: Count });

function countReplies(children: unknown[]): number {
  return children.reduce<number>((total, child) => {
    const nested = (child as { children?: unknown } | null)?.children;
    return total + 1 + (Array.isArray(nested) ? countReplies(nested) : 0);
  }, 0);
}

export function startPolls(deps: { store: Store; fetch?: typeof fetch; now?: () => number }): {
  runOnce(): Promise<void>; stop(): void;
} {
  const { store, fetch: request = fetch, now = Date.now } = deps;
  const asked = new Map<string, number>();
  const warned = new Set<string>();
  let stopped = false;

  async function ask(kind: string, url: string, every: number, save: (data: unknown) => void): Promise<void> {
    if (stopped || now() - (asked.get(url) ?? -Infinity) < every) return;
    asked.set(url, now());
    try {
      const response = await request(url, { headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (!stopped) save(data);
    } catch (error) {
      const warning = `Could not read ${kind} stats: ${(error as Error).message}`;
      if (warned.has(warning)) return;
      warned.add(warning);
      console.warn(warning);
    }
  }

  async function runOnce(): Promise<void> {
    for (const post of store.listPosts()) {
      if (post.platform !== 'hn' || post.status !== 'posted') continue;
      if (post.externalId === null || post.postedAt === null || now() - post.postedAt >= HN_MAX_AGE) continue;
      const url = `https://hn.algolia.com/api/v1/items/${encodeURIComponent(post.externalId)}`;
      await ask('HN', url, HN_EVERY, (data) => {
        const item = HnItem.parse(data);
        store.addStat({
          postId: post.id, score: item.points, comments: countReplies(item.children), views: null, source: 'api',
        });
      });
    }
    for (const repo of stopped ? [] : store.listRepos()) {
      const match = GITHUB_REPO.exec(repo.remoteUrl ?? '');
      if (!match) continue;
      await ask('GitHub', `https://api.github.com/repos/${match[1]}/${match[2]}`, GITHUB_EVERY, (data) => {
        const stars = GitHubRepo.parse(data).stargazers_count;
        if (stars !== store.getRepo(repo.id)?.stars) store.updateRepo(repo.id, { stars });
      });
    }
  }

  const timer = setInterval(() => {
    runOnce().catch((error: Error) => console.error(error));
  }, TICK);
  timer.unref();

  return {
    runOnce,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
