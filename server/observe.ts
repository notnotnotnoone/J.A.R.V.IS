import { z } from 'zod';
import { parsePostUrl, sameSubreddit } from './platforms.ts';
import type { Store } from './store.ts';
import type { Platform, Post } from './types.ts';

const HOUR = 60 * 60 * 1000;
const OPENED_WITHIN = 24 * HOUR;
const X_MATCH_LENGTH = 60;
const SHORT_MATCH = 12;
// The lookbehind gives a run of domain parts one place to start, so hostile text stays cheap.
const LINK = /https?:\/\/\S+|(?<![\p{L}\p{N}.-])(?:[a-z0-9-]+\.)+[a-z]{2,}\/\S*/giu;

export interface Seen {
  url: string; title: string; text: string;
  score: number | null; comments: number | null; views: number | null;
}

const Count = z.number().int().min(0).nullable();

/** What a web page claims to have shown. */
export const SeenItem: z.ZodType<Seen> = z.object({
  url: z.string().max(2000), title: z.string().max(1000), text: z.string().max(5000),
  score: Count, comments: Count, views: Count,
});

// extension/read.js has its own copy of this, and a test holds the two together.
export function matchText(platform: Platform, title: string, text: string): string {
  const raw = platform === 'x' ? text.replace(LINK, ' ') : title;
  const plain = raw.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return platform === 'x' ? [...plain].slice(0, X_MATCH_LENGTH).join('').trimEnd() : plain;
}

function matches(platform: Platform, seen: string, awaited: string): boolean {
  if (seen === awaited) return true;
  return platform === 'x' && awaited.length >= SHORT_MATCH && seen.startsWith(awaited);
}

// The same title can be posted in more than one place.
function elsewhere(url: string, post: Post): boolean {
  const subreddit = /^https?:\/\/[^/]+\/r\/([^/]+)/i.exec(url)?.[1];
  return Boolean(post.platform === 'reddit' && subreddit && post.subreddit && !sameSubreddit(subreddit, post.subreddit));
}

// The closest match comes first, then the post that was opened first.
function awaitedPosts(posts: Post[], now: number): { post: Post; match: string }[] {
  return posts
    .filter((post) => post.status === 'ready' && post.openedAt !== null && now - post.openedAt <= OPENED_WITHIN)
    .map((post) => ({ post, match: matchText(post.platform, post.title, post.body) }))
    .filter(({ match }) => match !== '')
    .sort((a, b) => b.match.length - a.match.length || a.post.openedAt! - b.post.openedAt!);
}

export function watchList(store: Store, now: number): { known: string[]; pending: { platform: Platform; match: string }[] } {
  const posts = store.listPosts();
  return {
    known: posts.filter((post) => post.externalId !== null).map((post) => `${post.platform}:${post.externalId}`),
    pending: awaitedPosts(posts, now).map(({ post, match }) => ({ platform: post.platform, match })),
  };
}

export function observe(store: Store, items: Seen[], now: number): { caught: number; updated: number } {
  const posts = store.listPosts();
  const known = new Map(posts
    .filter((post) => post.externalId !== null)
    .map((post) => [`${post.platform}:${post.externalId}`, post.id]));
  let awaited = awaitedPosts(posts, now);
  let caught = 0;
  let updated = 0;

  for (const item of items) {
    const link = parsePostUrl(item.url);
    if (link === null) continue;
    const key = `${link.platform}:${link.externalId}`;
    let postId = known.get(key);
    const isNew = postId === undefined;
    if (isNew) {
      const text = matchText(link.platform, item.title, item.text);
      const found = awaited.find(({ post, match }) =>
        post.platform === link.platform && matches(link.platform, text, match) && !elsewhere(item.url, post));
      if (!found) continue;
      // Every link a post already has is in `known`, so the store cannot refuse this one.
      store.markPosted(found.post.id, { url: link.url, externalId: link.externalId });
      postId = found.post.id;
      known.set(key, postId);
      awaited = awaited.filter((other) => other !== found);
      caught++;
    }
    const { score, comments, views } = item;
    if (score === null && comments === null && views === null) continue;
    // Some pages leave a number out. That does not mean it is gone.
    const last = store.latestStat(postId!);
    store.addStat({
      postId: postId!, score: score ?? last?.score ?? null, comments: comments ?? last?.comments ?? null,
      views: views ?? last?.views ?? null, source: 'extension',
    });
    if (!isNew) updated++;
  }
  return { caught, updated };
}
