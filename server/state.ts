import {
  compareToAverage, cooldownUntil, parsePostUrl, PLATFORM_NAMES, staleSince,
} from './platforms.ts';
import type { Store } from './store.ts';
import type {
  Campaign, CampaignKind, Config, Job, JobActivity, JobKind, Platform, Post, Repo,
} from './types.ts';

export interface PostView extends Post {
  score: number | null; comments: number | null; views: number | null;
  vsAverage: number | null; cooldownUntil: number | null;
}
export interface JobView { kind: JobKind; status: 'queued' | 'running' | 'failed'; error: string | null; campaignId: number | null }
export interface CampaignView { id: number; label: string; name: string; gist: string; evidence: string; kind: CampaignKind; posts: PostView[]; job: JobView | null }
export interface PitchView { id: number; name: string; gist: string; evidence: string; kind: CampaignKind; platforms: Platform[] }
export interface RepoView {
  id: number; name: string; path: string; summary: string; remoteUrl: string | null; stars: number | null; media: string[];
  campaigns: CampaignView[]; pitches: PitchView[];
  job: JobView | null;                                  // the most urgent of its jobs
}
export interface PlatformView { key: Platform; name: string; staleSince: number | null; statsUrl: string; posts: number }
export interface TodayItem { id: string; kind: 'post' | 'pitches' | 'stale' | 'failed'; text: string; meta: string; target: { type: 'post' | 'repo' | 'platform'; id: number | Platform } }
export interface AgentView { name: string; status: 'working' | 'idle' | 'seen'; doing: string | null; lastSeen: number | null }
export interface State {
  agents: AgentView[]; repos: RepoView[]; platforms: PlatformView[]; today: TodayItem[];
  views: string[]; humanizer: boolean; now: number;
  activity: JobActivity | null;
}

const DAY = 24 * 60 * 60 * 1000;
const PLATFORMS: Platform[] = ['reddit', 'hn', 'x'];
const STATS_FALLBACK: Record<Platform, string> = {
  reddit: 'https://www.reddit.com/user/me/submitted/',
  hn: 'https://news.ycombinator.com/',
  x: 'https://x.com/home',
};

// The newest job of each kind and target, so a retry or a success hides the failure before it.
function currentJobs(jobs: Job[]): Job[] {
  const latest = new Map<string, Job>();
  for (const job of jobs) {
    const key = `${job.kind} ${job.repoId} ${job.campaignId}`;
    if (!latest.has(key)) latest.set(key, job);
  }
  return [...latest.values()].filter((job) => job.status !== 'done');
}

function shownJob(jobs: Job[]): JobView | null {
  const job = jobs.find((j) => j.status === 'running')
    ?? jobs.findLast((j) => j.status === 'queued')
    ?? jobs[0];
  if (!job) return null;
  return {
    kind: job.kind, status: job.status as 'queued' | 'running' | 'failed',
    error: job.error, campaignId: job.campaignId,
  };
}

function statsUrl(platform: Platform, posted: Post[]): string {
  // The page that lists every post, so one visit syncs them all.
  if (platform === 'reddit') return STATS_FALLBACK.reddit;
  const newestFirst = posted.toSorted((a, b) => b.postedAt! - a.postedAt!);
  for (const post of newestFirst) {
    const link = parsePostUrl(post.url ?? '');
    if (!link) continue;
    if (platform !== 'x') return link.url;
    if (link.handle) return `https://x.com/${link.handle}`;
  }
  return STATS_FALLBACK[platform];
}

function claude(store: Store, repos: Repo[], campaigns: Campaign[]): AgentView[] {
  const running = store.listJobs().find((job) => job.status === 'running');
  let doing: string | null = null;
  if (running) {
    const repo = repos.find((r) => r.id === running.repoId)!.name;
    const label = campaigns.find((c) => c.id === running.campaignId)?.label;
    doing = running.kind === 'pitch' ? `pitching ${repo}` : `drafting ${repo} ${label}`;
  }
  const seen = store.listAgents();
  return [
    {
      name: 'Claude', status: running ? 'working' : 'idle', doing,
      lastSeen: seen.find((a) => a.name === 'Claude')?.lastSeen ?? null,
    },
    ...seen.filter((a) => a.name !== 'Claude')
      .map((a): AgentView => ({ name: a.name, status: 'seen', doing: null, lastSeen: a.lastSeen })),
  ];
}

export function buildState(
  store: Store, config: Config, views: string[], now: number, activity: JobActivity | null = null,
): State {
  const repos = store.listRepos();
  const campaigns = repos.flatMap((repo) => store.listCampaigns(repo.id));
  const posts = store.listPosts();
  const drafting = new Set(posts.filter((p) => p.status === 'drafting').map((p) => p.campaignId));
  const jobs = currentJobs(store.listJobs())
    // Nothing is left to retry once every post has its draft, whoever wrote it.
    .filter((job) => job.status !== 'failed' || job.kind !== 'draft' || drafting.has(job.campaignId!));
  const stats = new Map(posts.map((post) => [post.id, store.latestStat(post.id)]));
  const statOf = (id: number) => stats.get(id) ?? null;

  const postView = (post: Post): PostView => {
    const stat = statOf(post.id);
    return {
      ...post,
      score: stat?.score ?? null,
      comments: stat?.comments ?? null,
      views: stat?.views ?? null,
      vsAverage: compareToAverage(post, posts, statOf),
      cooldownUntil: post.status === 'posted' ? null : cooldownUntil(post, posts, config.cooldownHours, now),
    };
  };

  const repoViews = repos.map((repo): RepoView => {
    const own = campaigns.filter((c) => c.repoId === repo.id);
    return {
      id: repo.id, name: repo.name, path: repo.path, summary: repo.summary,
      remoteUrl: repo.remoteUrl, stars: repo.stars, media: repo.media,
      campaigns: own.filter((c) => c.status === 'kept').map((c) => ({
        id: c.id, label: c.label!, name: c.name, gist: c.gist, evidence: c.evidence, kind: c.kind,
        posts: posts.filter((p) => p.campaignId === c.id).map(postView),
        job: shownJob(jobs.filter((j) => j.campaignId === c.id)),
      })),
      pitches: own.filter((c) => c.status === 'pitched').map((c) => ({
        id: c.id, name: c.name, gist: c.gist, evidence: c.evidence, kind: c.kind, platforms: c.platforms,
      })),
      job: shownJob(jobs.filter((j) => j.repoId === repo.id)),
    };
  });

  const platforms = PLATFORMS.map((key): PlatformView => {
    const posted = posts.filter((p) => p.platform === key && p.status === 'posted');
    return {
      key,
      name: PLATFORM_NAMES[key],
      staleSince: staleSince(key, posts, statOf, config.staleHours, now),
      statsUrl: statsUrl(key, posted),
      posts: posted.length,
    };
  });

  const today: TodayItem[] = [];
  for (const repo of repoViews) {
    for (const campaign of repo.campaigns) {
      for (const post of campaign.posts) {
        if (post.status !== 'ready' || post.cooldownUntil !== null) continue;
        today.push({
          id: `post:${post.id}`, kind: 'post',
          text: `Post ${repo.name} ${campaign.label} to ${PLATFORM_NAMES[post.platform]}`,
          meta: 'ready', target: { type: 'post', id: post.id },
        });
      }
    }
  }
  for (const repo of repoViews) {
    const count = repo.pitches.length;
    if (count === 0) continue;
    today.push({
      id: `pitches:${repo.id}`, kind: 'pitches', text: `Pick campaigns for ${repo.name}`,
      meta: `${count} ${count === 1 ? 'pitch' : 'pitches'}`, target: { type: 'repo', id: repo.id },
    });
  }
  for (const platform of platforms) {
    if (platform.staleSince === null) continue;
    const days = Math.max(1, Math.floor((now - platform.staleSince) / DAY));
    today.push({
      id: `stale:${platform.key}`, kind: 'stale', text: `Open ${platform.name} and scroll until it syncs`,
      meta: `${days} ${days === 1 ? 'day' : 'days'} old`, target: { type: 'platform', id: platform.key },
    });
  }
  for (const job of jobs) {
    if (job.status !== 'failed') continue;
    const name = repos.find((r) => r.id === job.repoId)!.name;
    today.push({
      id: `failed:${job.id}`, kind: 'failed',
      text: `${job.kind === 'draft' ? 'Drafting' : 'Pitching'} failed for ${name}`,
      meta: 'failed', target: { type: 'repo', id: job.repoId },
    });
  }

  return {
    agents: claude(store, repos, campaigns),
    repos: repoViews,
    platforms,
    today,
    views,
    humanizer: Boolean(config.humanizer.command || config.humanizer.url || config.humanizer.tinker),
    now,
    activity,
  };
}
