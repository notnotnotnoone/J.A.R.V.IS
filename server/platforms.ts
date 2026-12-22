import type { Platform, Post, Stat } from './types.ts';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const STALE_AGE_DAYS = 30;

const REDDIT_HOSTS = new Set(['reddit.com', 'www.reddit.com', 'old.reddit.com', 'new.reddit.com', 'redd.it']);
const X_HOSTS = new Set(['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com']);

export const PLATFORM_NAMES: Record<Platform, string> = { reddit: 'Reddit', hn: 'HN', x: 'X' };

function subredditName(subreddit: string | null): string {
  return (subreddit ?? '').trim().replace(/^\/?r\//i, '').replace(/\/+$/, '').trim();
}

export function sameSubreddit(a: string | null, b: string | null): boolean {
  return subredditName(a).toLowerCase() === subredditName(b).toLowerCase();
}

export function submitLink(
  post: Pick<Post, 'platform' | 'title' | 'body' | 'subreddit'>,
  repoUrl: string | null,
): string {
  if (post.platform === 'hn') {
    const repo = repoUrl === null ? '' : `u=${encodeURIComponent(repoUrl)}&`;
    return `https://news.ycombinator.com/submitlink?${repo}t=${encodeURIComponent(post.title)}`;
  }
  if (post.platform === 'reddit') {
    const subreddit = subredditName(post.subreddit);
    const path = subreddit ? `/r/${encodeURIComponent(subreddit)}/submit` : '/submit';
    return `https://www.reddit.com${path}?type=TEXT&title=${encodeURIComponent(post.title)}&text=${encodeURIComponent(post.body)}`;
  }
  return `https://x.com/intent/post?text=${encodeURIComponent(post.body)}`;
}

export function clipboardText(post: Pick<Post, 'platform' | 'body'>): string {
  return post.body;
}

export function parsePostUrl(
  url: string,
): { platform: Platform; externalId: string; url: string; handle: string | null } | null {
  const text = url.trim();
  if (text === '') return null;
  let parsed: URL;
  try {
    parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const host = parsed.hostname;

  if (host === 'news.ycombinator.com') {
    if (parsed.pathname !== '/item') return null;
    const id = parsed.searchParams.get('id');
    if (id === null || !/^\d+$/.test(id)) return null;
    return {
      platform: 'hn', externalId: id, url: `https://news.ycombinator.com/item?id=${id}`, handle: null,
    };
  }

  if (REDDIT_HOSTS.has(host)) {
    let id: string | undefined;
    if (host === 'redd.it') {
      id = /^\/([A-Za-z0-9]+)\/?$/.exec(parsed.pathname)?.[1];
    } else {
      const match = /^\/(?:r|u|user)\/[^/]+\/comments\/([A-Za-z0-9]+)(?:\/|$)/.exec(parsed.pathname)
        ?? /^\/comments\/([A-Za-z0-9]+)(?:\/|$)/.exec(parsed.pathname);
      id = match?.[1];
    }
    if (!id) return null;
    id = id.toLowerCase();
    return {
      platform: 'reddit', externalId: id, url: `https://www.reddit.com/comments/${id}`, handle: null,
    };
  }

  if (X_HOSTS.has(host)) {
    const match = /^\/([A-Za-z0-9_]+)(?:\/web)?\/status\/(\d+)(?:\/|$)/.exec(parsed.pathname);
    if (!match) return null;
    const [, handle, id] = match;
    return {
      platform: 'x', externalId: id, url: `https://x.com/${handle}/status/${id}`,
      // X uses /i/status/<id> for links that do not name the author.
      handle: handle === 'i' ? null : handle,
    };
  }

  return null;
}

export function cooldownUntil(
  post: Pick<Post, 'id' | 'platform' | 'subreddit'>,
  all: Post[],
  hours: Record<Platform, number>,
  now: number,
): number | null {
  let latest: number | null = null;
  for (const other of all) {
    if (other.id === post.id) continue;
    if (other.platform !== post.platform) continue;
    if (other.status !== 'posted' || other.postedAt === null) continue;
    if (post.platform === 'reddit' && !sameSubreddit(other.subreddit, post.subreddit)) continue;
    if (latest === null || other.postedAt > latest) latest = other.postedAt;
  }
  if (latest === null) return null;
  const until = latest + hours[post.platform] * HOUR;
  return until > now ? until : null;
}

export function metric(platform: Platform, stat: Stat | null): number | null {
  if (stat === null) return null;
  if (platform === 'x') return stat.views ?? stat.score;
  return stat.score;
}

export function compareToAverage(
  post: Post,
  all: Post[],
  statOf: (id: number) => Stat | null,
): number | null {
  const own = metric(post.platform, statOf(post.id));
  if (own === null) return null;
  const values: number[] = [];
  for (const other of all) {
    if (other.id === post.id || other.platform !== post.platform || other.status !== 'posted') continue;
    const value = metric(other.platform, statOf(other.id));
    if (value !== null) values.push(value);
  }
  if (values.length === 0) return null;
  const mean = values.reduce((total, value) => total + value, 0) / values.length;
  if (mean === 0) return null;
  return Math.round((own / mean) * 10) / 10;
}

export function staleSince(
  platform: Platform,
  all: Post[],
  statOf: (id: number) => Stat | null,
  staleHours: number,
  now: number,
): number | null {
  if (platform === 'hn') return null;
  let oldest: number | null = null;
  for (const post of all) {
    if (post.platform !== platform || post.status !== 'posted' || post.postedAt === null) continue;
    if (now - post.postedAt >= STALE_AGE_DAYS * DAY) continue;
    const stat = statOf(post.id);
    const dataAt = stat === null ? post.postedAt : stat.takenAt;
    if (oldest === null || dataAt < oldest) oldest = dataAt;
  }
  if (oldest === null) return null;
  return now - oldest > staleHours * HOUR ? oldest : null;
}
