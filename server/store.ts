import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type {
  AgentSeen, Campaign, Draft, Job, JobKind, JobStatus, Pitch, PitchStyle, Post, Repo, Stat,
} from './types.ts';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS repos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    summary TEXT NOT NULL,
    remote_url TEXT,
    stars INTEGER,
    media TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS campaigns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
    label TEXT,
    name TEXT NOT NULL,
    gist TEXT NOT NULL,
    evidence TEXT NOT NULL,
    kind TEXT NOT NULL,
    platforms TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pitched',
    reject_reason TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'drafting',
    title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    subreddit TEXT,
    agent_title TEXT NOT NULL DEFAULT '',
    agent_body TEXT NOT NULL DEFAULT '',
    note TEXT,
    facts TEXT NOT NULL DEFAULT '[]',
    replies TEXT NOT NULL DEFAULT '[]',
    url TEXT,
    external_id TEXT,
    opened_at INTEGER,
    posted_at INTEGER,
    created_at INTEGER NOT NULL,
    UNIQUE (platform, external_id)
  );
  CREATE TABLE IF NOT EXISTS stats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    taken_at INTEGER NOT NULL,
    score INTEGER,
    comments INTEGER,
    views INTEGER,
    source TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS stats_by_post ON stats (post_id, taken_at);
  CREATE TABLE IF NOT EXISTS jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
    campaign_id INTEGER REFERENCES campaigns(id) ON DELETE CASCADE,
    pitch_style TEXT,
    status TEXT NOT NULL DEFAULT 'queued',
    error TEXT,
    created_at INTEGER NOT NULL,
    finished_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS agents (
    name TEXT PRIMARY KEY,
    last_seen INTEGER NOT NULL
  );
  PRAGMA user_version = 1;
`;

type Row = Record<string, any>;

const toRepo = (r: Row): Repo => ({
  id: r.id, name: r.name, path: r.path, summary: r.summary, remoteUrl: r.remote_url,
  stars: r.stars, media: JSON.parse(r.media), createdAt: r.created_at,
});

const toCampaign = (r: Row): Campaign => ({
  id: r.id, repoId: r.repo_id, label: r.label, name: r.name, gist: r.gist, evidence: r.evidence,
  kind: r.kind, platforms: JSON.parse(r.platforms), status: r.status,
  rejectReason: r.reject_reason, createdAt: r.created_at,
});

const toPost = (r: Row): Post => ({
  id: r.id, campaignId: r.campaign_id, platform: r.platform, status: r.status, title: r.title,
  body: r.body, subreddit: r.subreddit, agentTitle: r.agent_title, agentBody: r.agent_body,
  note: r.note, facts: JSON.parse(r.facts), replies: JSON.parse(r.replies), url: r.url,
  externalId: r.external_id, openedAt: r.opened_at, postedAt: r.posted_at, createdAt: r.created_at,
});

const toStat = (r: Row): Stat => ({
  postId: r.post_id, takenAt: r.taken_at, score: r.score, comments: r.comments,
  views: r.views, source: r.source,
});

const toJob = (r: Row): Job => ({
  id: r.id, kind: r.kind, repoId: r.repo_id, campaignId: r.campaign_id,
  pitchStyle: r.pitch_style ?? null, status: r.status,
  error: r.error, createdAt: r.created_at, finishedAt: r.finished_at,
});

export class Store {
  #db: DatabaseSync;
  #now: () => number;
  #listeners = new Set<() => void>();

  constructor(file: string, now: () => number = Date.now) {
    const onDisk = file !== ':memory:';
    if (onDisk) mkdirSync(dirname(file), { recursive: true });
    this.#db = new DatabaseSync(file);
    this.#now = now;
    if (onDisk) this.#db.exec('PRAGMA journal_mode = WAL');
    this.#db.exec('PRAGMA foreign_keys = ON');
    this.#db.exec(SCHEMA);
    // Existing databases created before pitch_style was added.
    const jobColumns = this.#all('PRAGMA table_info(jobs)').map((c) => c.name);
    if (!jobColumns.includes('pitch_style')) {
      this.#db.exec('ALTER TABLE jobs ADD COLUMN pitch_style TEXT');
    }
  }

  close(): void {
    this.#db.close();
  }

  onChange(fn: () => void): () => void {
    this.#listeners.add(fn);
    return () => {
      this.#listeners.delete(fn);
    };
  }

  addRepo(r: { name: string; path: string; summary: string; remoteUrl: string | null; media: string[] }): Repo {
    const existing = this.#get('SELECT * FROM repos WHERE path = ?', r.path);
    if (existing) return toRepo(existing);
    const id = this.#insert(
      'INSERT INTO repos (name, path, summary, remote_url, media, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      this.#freeName(r.name), r.path, r.summary, r.remoteUrl, JSON.stringify(r.media), this.#now(),
    );
    this.#changed();
    return this.getRepo(id)!;
  }

  // Agents look repos up by name, so two repos never share one.
  #freeName(name: string): string {
    let free = name;
    for (let n = 2; this.findRepo(free) !== null; n++) free = `${name} ${n}`;
    return free;
  }

  listRepos(): Repo[] {
    return this.#all('SELECT * FROM repos ORDER BY id').map(toRepo);
  }

  getRepo(id: number): Repo | null {
    const row = this.#get('SELECT * FROM repos WHERE id = ?', id);
    return row ? toRepo(row) : null;
  }

  findRepo(name: string): Repo | null {
    // Compared here because SQLite only folds the case of ASCII letters.
    const wanted = name.toLowerCase();
    return this.listRepos().find((repo) => repo.name.toLowerCase() === wanted) ?? null;
  }

  updateRepo(id: number, p: Partial<Pick<Repo, 'summary' | 'stars' | 'media' | 'remoteUrl'>>): void {
    const next = { ...this.#repo(id), ...p };
    this.#run(
      'UPDATE repos SET summary = ?, stars = ?, media = ?, remote_url = ? WHERE id = ?',
      next.summary, next.stars, JSON.stringify(next.media), next.remoteUrl, id,
    );
    this.#changed();
  }

  removeRepo(id: number): void {
    this.#repo(id);
    this.#run('DELETE FROM repos WHERE id = ?', id);
    this.#changed();
  }

  addPitches(repoId: number, pitches: Pitch[]): Campaign[] {
    this.#repo(repoId);
    const taken = new Set(this.listCampaigns(repoId).map((c) => c.name.toLowerCase()));
    const ids = this.#transaction(() => {
      const added: number[] = [];
      for (const pitch of pitches) {
        const key = pitch.name.toLowerCase();
        if (taken.has(key)) continue;
        taken.add(key);
        added.push(this.#insert(
          'INSERT INTO campaigns (repo_id, name, gist, evidence, kind, platforms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          repoId, pitch.name, pitch.gist, pitch.evidence, pitch.kind ?? 'text',
          JSON.stringify([...new Set(pitch.platforms)]), this.#now(),
        ));
      }
      return added;
    });
    if (ids.length) this.#changed();
    return ids.map((id) => this.#campaign(id));
  }

  listCampaigns(repoId: number): Campaign[] {
    return this.#all('SELECT * FROM campaigns WHERE repo_id = ? ORDER BY id', repoId).map(toCampaign);
  }

  getCampaign(id: number): Campaign | null {
    const row = this.#get('SELECT * FROM campaigns WHERE id = ?', id);
    return row ? toCampaign(row) : null;
  }

  keepCampaign(id: number): Campaign {
    const campaign = this.#campaign(id);
    if (campaign.status === 'kept') return campaign;
    this.#transaction(() => {
      const { kept } = this.#get(
        'SELECT COUNT(label) AS kept FROM campaigns WHERE repo_id = ?', campaign.repoId,
      )!;
      this.#run(
        "UPDATE campaigns SET status = 'kept', label = ?, reject_reason = NULL WHERE id = ?",
        `C${kept + 1}`, id,
      );
      for (const platform of campaign.platforms) {
        this.#run(
          'INSERT INTO posts (campaign_id, platform, created_at) VALUES (?, ?, ?)',
          id, platform, this.#now(),
        );
      }
    });
    this.#changed();
    return this.#campaign(id);
  }

  rejectCampaign(id: number, reason: string | null): Campaign {
    if (this.#campaign(id).status === 'kept') throw new Error(`Campaign ${id} is already kept`);
    this.#run("UPDATE campaigns SET status = 'rejected', reject_reason = ? WHERE id = ?", reason, id);
    this.#changed();
    return this.#campaign(id);
  }

  listPosts(campaignId?: number): Post[] {
    const rows = campaignId === undefined
      ? this.#all('SELECT * FROM posts ORDER BY id')
      : this.#all('SELECT * FROM posts WHERE campaign_id = ? ORDER BY id', campaignId);
    return rows.map(toPost);
  }

  getPost(id: number): Post | null {
    const row = this.#get('SELECT * FROM posts WHERE id = ?', id);
    return row ? toPost(row) : null;
  }

  saveDraft(postId: number, d: Draft): Post {
    this.#unposted(postId);
    return this.#updatePost(postId, {
      title: d.title, body: d.body, agent_title: d.title, agent_body: d.body,
      subreddit: d.subreddit, facts: JSON.stringify(d.facts), replies: JSON.stringify(d.replies),
    });
  }

  markReady(postId: number, p: { title: string; body: string; note: string | null }): Post {
    this.#unposted(postId);
    return this.#updatePost(postId, { status: 'ready', title: p.title, body: p.body, note: p.note });
  }

  editPost(postId: number, p: Partial<Pick<Post, 'title' | 'body' | 'subreddit'>>): Post {
    const next = { ...this.#post(postId), ...p };
    return this.#updatePost(postId, { title: next.title, body: next.body, subreddit: next.subreddit });
  }

  markOpened(postId: number): Post {
    return this.#updatePost(postId, { opened_at: this.#now() });
  }

  markPosted(postId: number, p: { url: string; externalId: string }): Post {
    const { platform, postedAt, externalId } = this.#post(postId);
    const other = this.#get(
      'SELECT id FROM posts WHERE platform = ? AND external_id = ? AND id <> ?', platform, p.externalId, postId,
    );
    if (other) throw new Error(`Post ${other.id} already has that link`);
    // The numbers so far belong to the page behind the old link.
    if (externalId !== null && externalId !== p.externalId) this.#run('DELETE FROM stats WHERE post_id = ?', postId);
    return this.#updatePost(postId, {
      status: 'posted', url: p.url, external_id: p.externalId,
      // Correcting a link does not make the post newer.
      posted_at: postedAt ?? this.#now(),
    });
  }

  addStat(s: Omit<Stat, 'takenAt'>): void {
    this.#post(s.postId);
    this.#run(
      'INSERT INTO stats (post_id, taken_at, score, comments, views, source) VALUES (?, ?, ?, ?, ?, ?)',
      s.postId, this.#now(), s.score, s.comments, s.views, s.source,
    );
    this.#changed();
  }

  latestStat(postId: number): Stat | null {
    const row = this.#get('SELECT * FROM stats WHERE post_id = ? ORDER BY taken_at DESC, id DESC', postId);
    return row ? toStat(row) : null;
  }

  enqueueJob(kind: JobKind, repoId: number, campaignId: number | null, pitchStyle: PitchStyle | null = null): Job {
    this.#repo(repoId);
    if (campaignId !== null && this.#campaign(campaignId).repoId !== repoId) {
      throw new Error(`Campaign ${campaignId} is not in repo ${repoId}`);
    }
    const existing = this.#get(
      "SELECT * FROM jobs WHERE kind = ? AND repo_id = ? AND campaign_id IS ? AND status IN ('queued', 'running')",
      kind, repoId, campaignId,
    );
    if (existing) return toJob(existing);
    const id = this.#insert(
      'INSERT INTO jobs (kind, repo_id, campaign_id, pitch_style, created_at) VALUES (?, ?, ?, ?, ?)',
      kind, repoId, campaignId, pitchStyle, this.#now(),
    );
    this.#changed();
    return toJob(this.#get('SELECT * FROM jobs WHERE id = ?', id)!);
  }

  nextQueuedJob(): Job | null {
    const row = this.#get("SELECT * FROM jobs WHERE status = 'queued' ORDER BY created_at, id");
    return row ? toJob(row) : null;
  }

  setJob(id: number, p: { status: JobStatus; error?: string | null }): void {
    const finishedAt = p.status === 'done' || p.status === 'failed' ? this.#now() : null;
    const { changes } = this.#run(
      'UPDATE jobs SET status = ?, error = ?, finished_at = ? WHERE id = ?',
      p.status, p.error ?? null, finishedAt, id,
    );
    if (!changes) throw new Error(`No job with id ${id}`);
    this.#changed();
  }

  listJobs(): Job[] {
    return this.#all('SELECT * FROM jobs ORDER BY created_at DESC, id DESC').map(toJob);
  }

  failInterruptedJobs(): number {
    const { changes } = this.#run(
      "UPDATE jobs SET status = 'failed', error = 'Stopped when the app closed', finished_at = ? WHERE status IN ('queued', 'running')",
      this.#now(),
    );
    if (changes) this.#changed();
    return Number(changes);
  }

  touchAgent(name: string): void {
    this.#run(
      'INSERT INTO agents (name, last_seen) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET last_seen = excluded.last_seen',
      name, this.#now(),
    );
    this.#changed();
  }

  listAgents(): AgentSeen[] {
    return this.#all('SELECT * FROM agents ORDER BY name')
      .map((r) => ({ name: r.name, lastSeen: r.last_seen }));
  }

  #unposted(id: number): void {
    if (this.#post(id).status === 'posted') throw new Error(`Post ${id} is already posted`);
  }

  #repo(id: number): Repo {
    const repo = this.getRepo(id);
    if (!repo) throw new Error(`No repo with id ${id}`);
    return repo;
  }

  #campaign(id: number): Campaign {
    const campaign = this.getCampaign(id);
    if (!campaign) throw new Error(`No campaign with id ${id}`);
    return campaign;
  }

  #post(id: number): Post {
    const post = this.getPost(id);
    if (!post) throw new Error(`No post with id ${id}`);
    return post;
  }

  // Column names come from the literals above, never from input.
  #updatePost(id: number, columns: Record<string, SQLInputValue>): Post {
    this.#post(id);
    const set = Object.keys(columns).map((column) => `${column} = ?`).join(', ');
    this.#run(`UPDATE posts SET ${set} WHERE id = ?`, ...Object.values(columns), id);
    this.#changed();
    return this.#post(id);
  }

  #get(sql: string, ...params: SQLInputValue[]): Row | undefined {
    return this.#db.prepare(sql).get(...params) as Row | undefined;
  }

  #all(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.#db.prepare(sql).all(...params) as Row[];
  }

  #run(sql: string, ...params: SQLInputValue[]) {
    return this.#db.prepare(sql).run(...params);
  }

  #insert(sql: string, ...params: SQLInputValue[]): number {
    return Number(this.#run(sql, ...params).lastInsertRowid);
  }

  #transaction<T>(work: () => T): T {
    this.#db.exec('BEGIN');
    try {
      const result = work();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  #changed(): void {
    for (const fn of this.#listeners) fn();
  }
}
