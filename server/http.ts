import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import {
  ConfigFile,
  loadRawConfig,
  saveConfigFile,
  saveTinkerApiKey,
  tinkerKeyStatus,
} from './config.ts';
import {
  INKLING_TWEET_V5_MODEL,
  INKLING_TWEET_V5_SYSTEM_PROMPT,
  TINKER_BASE_URL,
} from './humanize.ts';
import { observe, SeenItem, watchList } from './observe.ts';
import { clipboardText, parsePostUrl, PLATFORM_NAMES, submitLink } from './platforms.ts';
import { findRepos } from './repos.ts';
import { buildState } from './state.ts';
import type { Store } from './store.ts';
import { refreshRepo, trackRepo } from './track.ts';
import type { Campaign, Config, JobActivity, JobKind, PitchStyle, Post, Repo } from './types.ts';

export interface AppDeps {
  store: Store; config: Config; root: string;           // root holds web/, views/ and node_modules/
  onJob: () => void;                                     // called after a job is queued
  activity?: () => JobActivity | null;
  onActivity?: (listener: () => void) => () => void;
  mcp?: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>;
  reveal?: (file: string) => void;                       // opens the file manager
}

const MAX_BODY = 1024 * 1024;
const CHANGE_DELAY = 100;
const REFRESH = 60_000;
const EXTENSION_ROUTES = new Set(['/api/watch', '/api/observe']);

const LIBRARIES: Record<string, string> = {
  'preact.js': 'node_modules/preact/dist/preact.mjs',
  'preact-hooks.js': 'node_modules/preact/hooks/dist/hooks.mjs',
  'htm.js': 'node_modules/htm/dist/htm.module.js',
};

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const RepoPaths = z.object({ paths: z.array(z.string().min(1)).min(1) });
const PitchOptions = z.object({ style: z.enum(['general', 'balanced', 'creative']).optional() });
const RevealFile = z.object({ file: z.string() });
const Rejection = z.object({ reason: z.string().optional() });
const Edit = z.object({ title: z.string(), body: z.string(), subreddit: z.string().nullable() }).partial();
const PostedLink = z.object({ url: z.string() });
const Observed = z.object({ items: z.array(z.unknown()).max(100) });
const SettingsUpdate = z.object({
  config: ConfigFile,
  tinkerApiKey: z.string().optional(),
  clearTinkerApiKey: z.boolean().optional(),
});

const TINKER_DEFAULTS = {
  model: INKLING_TWEET_V5_MODEL,
  baseUrl: TINKER_BASE_URL,
  apiKeyEnv: 'TINKER_API_KEY',
  systemPrompt: INKLING_TWEET_V5_SYSTEM_PROMPT,
  temperature: 0.7,
  maxTokens: 512,
};

function parse<T>(schema: z.ZodType<T>, body: unknown, message: string): T {
  const result = schema.safeParse(body);
  if (!result.success) throw new HttpError(400, message);
  return result.data;
}

function send(res: http.ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}

function allowed(req: http.IncomingMessage, path: string, port: number): boolean {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!hosts.includes(req.headers.host ?? '')) return false;
  const { origin, 'sec-fetch-site': site } = req.headers;
  // A plain GET from another website has no Origin, and reading an address can already do harm.
  if (/^\/(api|mcp)(\/|$)/.test(path) && !EXTENSION_ROUTES.has(path)
    && site !== undefined && site !== 'same-origin' && site !== 'none') return false;
  if (origin === undefined) return true;
  if (origin.startsWith('chrome-extension://')) return EXTENSION_ROUTES.has(path);
  return hosts.some((host) => origin === `http://${host}`);
}

// Checked from the headers alone, so the MCP handler still gets the body unread.
function checkBody(req: http.IncomingMessage): void {
  const length = req.headers['content-length'];
  const chunked = req.headers['transfer-encoding'] !== undefined;
  if (!chunked && !Number(length)) return;
  const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') throw new HttpError(400, 'Send JSON');
  if (Number(length) > MAX_BODY) throw new HttpError(400, 'That request is too big');
}

async function readBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(400, 'That request is too big');
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'That is not valid JSON');
  }
}

function listViews(root: string): string[] {
  const views = join(root, 'views');
  if (!existsSync(views)) return [];
  return readdirSync(views).filter((name) => existsSync(join(views, name, 'index.js'))).sort();
}

function staticFile(root: string, path: string): string | null {
  if (path === '/') return join(root, 'web', 'index.html');
  const match = /^\/(web|views|lib)\/(.+)$/.exec(path);
  if (!match) return null;
  const [, folder, rest] = match;
  if (folder === 'lib') return Object.hasOwn(LIBRARIES, rest) ? join(root, LIBRARIES[rest]) : null;
  let name: string;
  try {
    name = decodeURIComponent(rest);
  } catch {
    return null;
  }
  if (name.includes('\0')) return null;
  const base = join(root, folder);
  const file = resolve(base, name);
  const inside = relative(base, file);
  if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) return null;
  return file;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function serveStatic(res: http.ServerResponse, root: string, path: string): void {
  const file = staticFile(root, path);
  if (file === null || !isFile(file)) throw new HttpError(404, 'Not found');
  res.writeHead(200, {
    'content-type': CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
  });
  res.end(readFileSync(file));
}

function events(res: http.ServerResponse, store: Store, onActivity?: AppDeps['onActivity']): void {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
  res.write(': connected\n\n');
  let pending: NodeJS.Timeout | undefined;
  const tell = () => res.write('event: change\ndata: {}\n\n');
  const schedule = () => {
    pending ??= setTimeout(() => {
      pending = undefined;
      tell();
    }, CHANGE_DELAY);
  };
  const stop = store.onChange(schedule);
  const stopActivity = onActivity?.(schedule);
  // Time alone changes the state too: cooldowns end and stats go stale.
  const refresh = setInterval(tell, REFRESH);
  res.on('close', () => {
    stop();
    stopActivity?.();
    clearTimeout(pending);
    clearInterval(refresh);
  });
}

// Windows ignores case in paths, so two spellings are one folder.
function folderKey(path: string): string {
  const full = resolve(path);
  return process.platform === 'win32' ? full.toLowerCase() : full;
}

function trackedFolders(store: Store): Set<string> {
  return new Set(store.listRepos().map((repo) => folderKey(repo.path)));
}

function addRepos(store: Store, paths: string[]): Repo[] {
  for (const path of paths) {
    if (!isAbsolute(path) || !existsSync(join(path, '.git'))) {
      throw new HttpError(400, `${path} is not a git repo`);
    }
  }
  const added: Repo[] = [];
  for (const path of paths) {
    if (trackedFolders(store).has(folderKey(path))) continue;
    added.push(trackRepo(store, path));
  }
  return added;
}

export function createApp(deps: AppDeps): http.Server {
  const { store, config, root } = deps;

  const found = <T>(value: T | null, what: string): T => {
    if (value === null) throw new HttpError(404, `No such ${what}`);
    return value;
  };
  const repoOf = (id: string): Repo => found(store.getRepo(Number(id)), 'repo');
  const campaignOf = (id: string): Campaign => found(store.getCampaign(Number(id)), 'campaign');
  const postOf = (id: string): Post => found(store.getPost(Number(id)), 'post');

  const queue = (kind: JobKind, repoId: number, campaignId: number | null, pitchStyle: PitchStyle | null = null) => {
    const job = store.enqueueJob(kind, repoId, campaignId, pitchStyle);
    deps.onJob();
    return job;
  };

  type Handler = (id: string, body: unknown, query: URLSearchParams) => unknown;
  const routes: [string, RegExp, Handler][] = [
    ['GET', /^\/api\/state$/, () => buildState(store, config, listViews(root), Date.now(), deps.activity?.() ?? null)],
    ['GET', /^\/api\/settings$/, () => {
      const raw = loadRawConfig(root);
      const apiKeyEnv = raw.humanizer.tinker?.apiKeyEnv ?? TINKER_DEFAULTS.apiKeyEnv;
      return {
        config: raw,
        defaults: { tinker: TINKER_DEFAULTS },
        tinkerKey: tinkerKeyStatus(config.dataDir, apiKeyEnv),
      };
    }],
    ['PUT', /^\/api\/settings$/, (_, body) => {
      const parsed = SettingsUpdate.safeParse(body);
      if (!parsed.success) throw new HttpError(400, z.prettifyError(parsed.error));
      const { config: nextRaw, tinkerApiKey, clearTinkerApiKey } = parsed.data;
      const previousDataDir = config.dataDir;
      const previousPort = config.port;
      saveConfigFile(root, nextRaw);
      if (clearTinkerApiKey) saveTinkerApiKey(config.dataDir, null);
      else if (tinkerApiKey && tinkerApiKey.trim()) saveTinkerApiKey(config.dataDir, tinkerApiKey);
      // Apply live-reloadable settings immediately. port and dataDir take effect on restart.
      config.claudeModel = nextRaw.claudeModel;
      config.cooldownHours = nextRaw.cooldownHours;
      config.staleHours = nextRaw.staleHours;
      config.humanizer = nextRaw.humanizer;
      const restartRequired = nextRaw.port !== previousPort || resolve(root, nextRaw.dataDir) !== previousDataDir;
      const apiKeyEnv = nextRaw.humanizer.tinker?.apiKeyEnv ?? TINKER_DEFAULTS.apiKeyEnv;
      return {
        config: nextRaw,
        defaults: { tinker: TINKER_DEFAULTS },
        tinkerKey: tinkerKeyStatus(config.dataDir, apiKeyEnv),
        restartRequired,
      };
    }],
    ['GET', /^\/api\/scan$/, (_, __, query) => {
      const dir = query.get('dir');
      if (!dir) throw new HttpError(400, 'Name a folder');
      let repos;
      try {
        repos = findRepos(dir);
      } catch (error) {
        throw new HttpError(400, (error as Error).message);
      }
      const tracked = trackedFolders(store);
      return repos.map((repo) => ({ ...repo, added: tracked.has(folderKey(repo.path)) }));
    }],
    ['POST', /^\/api\/repos$/, (_, body) =>
      addRepos(store, parse(RepoPaths, body, 'Choose at least one repo').paths)],
    ['DELETE', /^\/api\/repos\/(\d+)$/, (id) => {
      store.removeRepo(repoOf(id).id);
      return {};
    }],
    ['POST', /^\/api\/repos\/(\d+)\/pitch$/, (id, body) => {
      const repo = repoOf(id);
      const { style } = parse(PitchOptions, body, 'Choose general, balanced or creative');
      refreshRepo(store, repo);
      return queue('pitch', repo.id, null, style ?? 'general');
    }],
    ['POST', /^\/api\/repos\/(\d+)\/reveal$/, (id, body) => {
      const repo = repoOf(id);
      const { file } = parse(RevealFile, body, 'Name a file');
      if (!repo.media.includes(file)) throw new HttpError(400, 'That file is not in the repo media');
      deps.reveal?.(join(repo.path, ...file.split('/')));
      return {};
    }],
    ['POST', /^\/api\/campaigns\/(\d+)\/keep$/, (id) => {
      const campaign = campaignOf(id);
      if (campaign.status === 'kept') return campaign;
      const kept = store.keepCampaign(campaign.id);
      queue('draft', kept.repoId, kept.id);
      return kept;
    }],
    ['POST', /^\/api\/campaigns\/(\d+)\/reject$/, (id, body) => {
      const campaign = campaignOf(id);
      const { reason } = parse(Rejection, body, 'The reason must be text');
      return store.rejectCampaign(campaign.id, reason?.trim() || null);
    }],
    ['POST', /^\/api\/campaigns\/(\d+)\/draft$/, (id) => {
      const campaign = campaignOf(id);
      if (campaign.status !== 'kept') throw new HttpError(409, 'Keep the campaign first');
      return queue('draft', campaign.repoId, campaign.id);
    }],
    ['PATCH', /^\/api\/posts\/(\d+)$/, (id, body) => {
      const post = postOf(id);
      const edit = parse(Edit, body, 'Title, body and subreddit must be text');
      if (post.status === 'posted') throw new HttpError(409, 'That post is already live');
      return store.editPost(post.id, edit);
    }],
    ['POST', /^\/api\/posts\/(\d+)\/open$/, (id) => {
      const post = postOf(id);
      if (post.status !== 'ready') throw new HttpError(409, 'That post is not ready');
      if (post.platform === 'hn' && !post.title.trim()) throw new HttpError(400, 'Write a title first');
      const repo = store.getRepo(store.getCampaign(post.campaignId)!.repoId)!;
      store.markOpened(post.id);
      return { url: submitLink(post, repo.remoteUrl), clipboard: clipboardText(post) };
    }],
    ['POST', /^\/api\/posts\/(\d+)\/posted$/, (id, body) => {
      const post = postOf(id);
      const message = `That link is not a post on ${PLATFORM_NAMES[post.platform]}`;
      const link = parsePostUrl(parse(PostedLink, body, message).url);
      if (link?.platform !== post.platform) throw new HttpError(400, message);
      return store.markPosted(post.id, { url: link.url, externalId: link.externalId });
    }],
    ['GET', /^\/api\/watch$/, () => watchList(store, Date.now())],
    ['POST', /^\/api\/observe$/, (_, body) => {
      const { items } = parse(Observed, body, 'Send up to 100 items');
      // One bad item is dropped, not the whole page it came from.
      return observe(store, items.flatMap((item) => SeenItem.safeParse(item).data ?? []), Date.now());
    }],
  ];

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(`http://localhost${req.url}`);
    const path = url.pathname;
    const { port } = server.address() as AddressInfo;
    if (!allowed(req, path, port)) throw new HttpError(403, 'Not allowed from there');
    checkBody(req);

    if (path === '/mcp' && deps.mcp) {
      // A body without a length cannot be capped without reading it.
      if (req.headers['transfer-encoding'] !== undefined) throw new HttpError(400, 'Send a content length');
      return deps.mcp(req, res);
    }
    if (req.method === 'GET' && path === '/api/events') return events(res, store, deps.onActivity);

    for (const [method, pattern, handler] of routes) {
      const match = req.method === method && pattern.exec(path);
      if (!match) continue;
      const body = method === 'GET' ? {} : await readBody(req);
      return send(res, 200, handler(match[1], body, url.searchParams));
    }
    if (req.method === 'GET') return serveStatic(res, root, path);
    throw new HttpError(404, 'Not found');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error: Error) => {
      // The store refuses to change what is already kept, posted or linked.
      const conflict = / already (kept|posted|has that link)$/.test(error.message);
      const status = error instanceof HttpError ? error.status : conflict ? 409 : 500;
      if (status === 500) console.error(error);
      req.resume();
      if (res.headersSent) res.end();
      else send(res, status, { error: error.message });
    });
  });
  return server;
}
