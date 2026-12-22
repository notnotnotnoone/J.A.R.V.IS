import type { Humanize } from './humanize.ts';
import { checkSlop } from './slop.ts';
import type { Store } from './store.ts';
import type { Draft, Post } from './types.ts';

export type DraftResult = { ok: true; post: Post } | { ok: false; problems: string[] };

const HUMANIZER_FAILED = 'Humanizer failed, this is the plain draft';

const refused = (...problems: string[]): DraftResult => ({ ok: false, problems });

function checkDraft(post: Post, d: Draft): string[] {
  const problems: string[] = [];
  if (post.platform === 'hn') {
    if (d.title.trim() || d.body.trim()) {
      problems.push('HN bans generated text. Send facts and replies only, with no title or body');
    }
    if (d.facts.length < 3) problems.push('Send at least three facts');
    return problems;
  }
  if (post.platform === 'reddit') {
    if (!d.title.trim()) problems.push('Add a title');
    if (!d.subreddit) problems.push('Name a subreddit');
  }
  // An empty body would also read as a post nobody has drafted yet.
  if (!d.body.trim()) problems.push('Add a body');
  return [...problems, ...checkSlop({ platform: post.platform, title: d.title, body: d.body })];
}

export async function takeDraft(
  deps: { store: Store; humanize: Humanize | null },
  postId: number,
  d: Draft,
): Promise<DraftResult> {
  const { store, humanize } = deps;
  const post = store.getPost(postId);
  if (post === null) return refused(`There is no post with id ${postId}`);
  if (post.status === 'posted') return refused('That post is already live');
  // A drafting post with an agent body is one the humanizer is working on.
  if (post.status === 'ready' || post.agentBody) return refused('That post is already drafted');

  const draft: Draft = {
    ...d,
    subreddit: d.subreddit?.trim() || null,
    facts: d.facts.filter((fact) => fact.trim()),
  };
  const problems = checkDraft(post, draft);
  if (problems.length > 0) return refused(...problems);

  if (post.platform === 'hn') {
    store.saveDraft(postId, { ...draft, title: '', body: '' });
    // Any words already there are the owner's own.
    return { ok: true, post: store.markReady(postId, { title: post.title, body: post.body, note: null }) };
  }

  store.saveDraft(postId, draft);
  let body = draft.body;
  let note: string | null = null;
  if (humanize) {
    try {
      const rewritten = (await humanize(draft.body)).trim();
      if (!rewritten) throw new Error('The humanizer sent no text');
      body = rewritten;
    } catch (error) {
      console.error((error as Error).message);
      note = HUMANIZER_FAILED;
    }
  }

  const current = store.getPost(postId);
  if (current === null) return refused('That repo was removed while the draft was being rewritten');
  if (current.status === 'posted') return refused('That post was marked posted while the draft was being rewritten');
  // Words the owner typed while waiting win over the rewrite.
  if (current.body !== draft.body) body = current.body;
  return { ok: true, post: store.markReady(postId, { title: current.title, body, note }) };
}

export function finishInterruptedDrafts(store: Store): number {
  const stuck = store.listPosts()
    .filter((post) => post.status === 'drafting' && (post.agentBody !== '' || post.facts.length > 0));
  for (const post of stuck) {
    const note = post.platform === 'hn' ? null : HUMANIZER_FAILED;
    store.markReady(post.id, { title: post.title, body: post.body, note });
  }
  return stuck.length;
}
