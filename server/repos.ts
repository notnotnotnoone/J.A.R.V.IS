import { execFileSync } from 'node:child_process';
import {
  existsSync, lstatSync, readdirSync, readFileSync, statSync, type Dirent,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';

export interface FoundRepo { name: string; path: string; summary: string; hasReadme: boolean }
export interface RepoDetails {
  name: string; path: string; summary: string; remoteUrl: string | null;
  media: string[]; launchVideo: string | null;
}

const DEFAULT_DEPTH = 3;
const DEFAULT_COMMITS = 40;
const SUMMARY_LENGTH = 160;
const MAX_MEDIA = 30;
const MAX_MEDIA_BYTES = 100 * 1024 * 1024;
const MEDIA_TYPES = new Map([
  ['.gif', 0], ['.mp4', 0], ['.webm', 0],
  ['.png', 1], ['.jpg', 1],
]);

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

function isRepoFolder(path: string): boolean {
  return existsSync(join(path, '.git'));
}

function cleanInline(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(https?:\/\/[^>\s]+)>/g, '$1')
    .replace(/!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)/g, ' ')
    .replace(/!\[[^\]]*\]\[[^\]]*\]/g, ' ')
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
    .replace(/<\/?[A-Za-z][^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isBlockLine(line: string): boolean {
  if (/^#{1,6}(?:\s|$)/.test(line)) return true;
  if (/^>/.test(line)) return true;
  if (line.includes('[![')) return true;
  if (/^\[[^\]]+\]:\s*\S/.test(line)) return true;
  return false;
}

function cutSummary(text: string): string {
  if (text.length <= SUMMARY_LENGTH) return text;
  let cut = text.slice(0, SUMMARY_LENGTH);
  if (!/\s/.test(text[SUMMARY_LENGTH])) {
    const space = cut.lastIndexOf(' ');
    if (space > 0) cut = cut.slice(0, space);
  }
  return cut.trimEnd();
}

function summarize(readme: string): string {
  const lines = readme.replace(/^\uFEFF/, '').split(/\r?\n/);
  const paragraph: string[] = [];
  let inFence = false;

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();

    if (/^(```|~~~)/.test(line)) {
      if (paragraph.length > 0) break;
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (line === '') {
      if (paragraph.length > 0) break;
      continue;
    }

    const next = (lines[index + 1] ?? '').trim();
    if (/^(?:=+|-+)$/.test(next) && next.length > 0) {
      if (paragraph.length > 0) break;
      index++;
      continue;
    }
    if (/^(?:[-*_]\s*){3,}$/.test(line) || /^=+$/.test(line)) {
      if (paragraph.length > 0) break;
      continue;
    }
    if (isBlockLine(line)) {
      if (paragraph.length > 0) break;
      continue;
    }

    const text = cleanInline(line);
    if (text === '') continue;
    paragraph.push(text);
  }

  return cutSummary(paragraph.join(' '));
}

function readReadme(repoPath: string): { summary: string; hasReadme: boolean } {
  let entries: Dirent[];
  try {
    entries = readdirSync(repoPath, { withFileTypes: true });
  } catch {
    return { summary: '', hasReadme: false };
  }
  const readme = entries.find(
    (entry) => entry.name.toLowerCase() === 'readme.md' && (entry.isFile() || entry.isSymbolicLink()),
  );
  if (readme === undefined) return { summary: '', hasReadme: false };
  try {
    const text = readFileSync(join(repoPath, readme.name), 'utf8');
    return { summary: summarize(text), hasReadme: true };
  } catch {
    return { summary: '', hasReadme: true };
  }
}

function compareRepos(a: FoundRepo, b: FoundRepo): number {
  const aName = a.name.toLowerCase();
  const bName = b.name.toLowerCase();
  if (aName !== bName) return aName < bName ? -1 : 1;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

export function findRepos(dir: string, maxDepth = DEFAULT_DEPTH): FoundRepo[] {
  let isDirectory = false;
  try {
    isDirectory = statSync(dir).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (!isDirectory) throw new Error(`No folder at ${dir}`);

  const found: FoundRepo[] = [];
  const visit = (folder: string, depth: number): void => {
    if (isRepoFolder(folder)) {
      found.push({ name: basename(folder), path: folder, ...readReadme(folder) });
      return;
    }
    if (depth >= maxDepth) return;

    let entries: Dirent[];
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      visit(join(folder, entry.name), depth + 1);
    }
  };

  visit(resolve(dir), 0);
  return found.sort(compareRepos);
}

function normalizeRemote(raw: string): string | null {
  const value = raw.trim();
  if (value === '') return null;

  let host: string;
  let path: string;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return null;
    }
    if (!['http:', 'https:', 'ssh:', 'git:', 'git+ssh:'].includes(url.protocol)) return null;
    host = url.hostname;
    path = url.pathname;
  } else {
    const match = /^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/.exec(value);
    if (match === null) return null;
    host = match[1];
    path = match[2];
    if (/^[a-z]$/i.test(host)) return null;
  }

  path = path
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '');
  if (host === '' || path === '') return null;
  return `https://${host}/${path}`;
}

function readRemote(repoPath: string): string | null {
  if (!isRepoFolder(repoPath)) return null;
  try {
    return normalizeRemote(git(repoPath, ['config', '--local', '--get', 'remote.origin.url']));
  } catch {
    return null;
  }
}

function isVisiblePath(path: string): boolean {
  return path.split('/').every(
    (segment) => segment !== '' && segment !== 'node_modules' && !segment.startsWith('.'),
  );
}

function listMedia(repoPath: string): { path: string; kind: number }[] {
  if (!isRepoFolder(repoPath)) return [];
  let output: string;
  try {
    output = git(repoPath, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']);
  } catch {
    return [];
  }

  const files: { path: string; kind: number }[] = [];
  for (const path of output.split('\0')) {
    if (path === '' || !isVisiblePath(path)) continue;
    const dot = path.lastIndexOf('.');
    const slash = path.lastIndexOf('/');
    if (dot <= slash) continue;
    const kind = MEDIA_TYPES.get(path.slice(dot).toLowerCase());
    if (kind === undefined) continue;
    try {
      const stat = lstatSync(join(repoPath, ...path.split('/')));
      if (!stat.isFile() || stat.size > MAX_MEDIA_BYTES) continue;
    } catch {
      continue;
    }
    files.push({ path, kind });
  }
  return files.sort((a, b) => a.kind - b.kind || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function readRepo(path: string): RepoDetails {
  const repoPath = resolve(path);
  const files = listMedia(repoPath);
  const launch = files.find(
    (file) => file.kind === 0 && file.path.startsWith('brag-output/') && file.path.toLowerCase().endsWith('.mp4'),
  );
  return {
    name: basename(repoPath),
    path: repoPath,
    summary: readReadme(repoPath).summary,
    remoteUrl: readRemote(repoPath),
    media: files.slice(0, MAX_MEDIA).map((file) => file.path),
    launchVideo: launch?.path ?? null,
  };
}

export function recentCommits(path: string, count = DEFAULT_COMMITS): string[] {
  const repoPath = resolve(path);
  if (count <= 0 || !isRepoFolder(repoPath)) return [];
  try {
    const output = git(repoPath, [
      'log',
      `--max-count=${Math.floor(count)}`,
      '--no-show-signature',
      '--date=short',
      '--format=%h %ad %s',
    ]);
    return output.split(/\r?\n/).filter((line) => line !== '');
  } catch {
    return [];
  }
}
