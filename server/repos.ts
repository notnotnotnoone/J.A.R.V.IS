import { execFileSync } from 'node:child_process';
import {
  existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync, type Dirent,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { findProgram } from './programs.ts';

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
  const program = findProgram('git');
  if (program === null) throw new Error('Git is not installed or not on PATH');
  // A repo's own config can name a program for git to run as its file monitor.
  return execFileSync(program, ['-c', 'core.fsmonitor=false', ...args], {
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
    .replace(/!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)/g, ' ')
    .replace(/!\[[^\]]*\]\[[^\]]*\]/g, ' ')
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

// Runs on the whole file, because comments, tags and headings can span lines.
function dropBlocks(readme: string): string {
  return readme
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/^---\n[\s\S]*?\n---(?=\n|$)/, '')
    .replace(/^[ \t]*(```+|~~~+)[^\n]*\n[\s\S]*?(?:^[ \t]*\1[^\n]*$|(?![\s\S]))/gm, '\n\n')
    .replace(/<!--[\s\S]*?(?:-->|$(?![\s\S]))/g, ' ')
    .replace(/<(h[1-6])\b[^<>]*>[\s\S]*?<\/\1>/gi, '\n\n')
    .replace(/<\/(?:p|div|table|ul|ol)>/gi, '\n\n')
    .replace(/<(https?:\/\/[^>\s]+)>/g, '$1')
    .replace(/<\/?[A-Za-z][^<>]*>/g, ' ');
}

// Runs on the whole paragraph, because bold text can span lines.
function stripMarks(text: string): string {
  return text
    .replace(/`+([^`]+)`+/g, '$1')
    .replace(/(\*{1,3})(?=\S)(.*?\S)\1/g, '$2')
    .replace(/(?<![\p{L}\p{N}_])(_{1,3})(?=\S)(.*?\S)\1(?![\p{L}\p{N}_])/gu, '$2')
    .replace(/\p{Emoji_Presentation}\u{FE0F}?/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isBlockLine(line: string): boolean {
  if (/^#{1,6}(?:\s|$)/.test(line)) return true;
  if (/^>/.test(line)) return true;
  if (/^\|/.test(line)) return true;
  if (/^(?:[-*+]|\d+[.)])\s/.test(line)) return true;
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
  return cut.replace(/\p{Surrogate}$/u, '').trimEnd();
}

function summarize(readme: string): string {
  const lines = dropBlocks(readme).split('\n');
  const paragraph: string[] = [];

  for (let index = 0; index < lines.length; index++) {
    // Four spaces start a code block, but only outside a paragraph.
    if (paragraph.length === 0 && /^(?: {4}|\t)/.test(lines[index])) continue;
    const line = lines[index].trim();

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

  return cutSummary(stripMarks(paragraph.join(' ')));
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
    const file = realpathSync(join(repoPath, readme.name));
    // A link may point anywhere on the disk.
    if (!file.startsWith(realpathSync(repoPath) + sep)) return { summary: '', hasReadme: true };
    const text = readFileSync(file, 'utf8');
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

// Accepts what people paste: quotes from "Copy as path", and ~ for the home folder.
function typedFolder(text: string): string {
  return text.trim().replace(/^"(.*)"$/, '$1').replace(/^~(?=$|[\\/])/, () => homedir());
}

export function findRepos(typed: string, maxDepth = DEFAULT_DEPTH): FoundRepo[] {
  const dir = typedFolder(typed);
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
    host = url.protocol.startsWith('http') ? url.host : url.hostname;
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

// Read from disk because brag-output/ is often git-ignored.
function listLaunchFiles(repoPath: string): string[] {
  try {
    return readdirSync(join(repoPath, 'brag-output'), { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => `brag-output/${entry.name}`);
  } catch {
    return [];
  }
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
  for (const path of new Set([...output.split('\0'), ...listLaunchFiles(repoPath)])) {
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
  const media = files.slice(0, MAX_MEDIA).map((file) => file.path);
  if (launch !== undefined && !media.includes(launch.path)) media[media.length - 1] = launch.path;
  const remoteUrl = readRemote(repoPath);
  return {
    // The public name is the one people will see in a post. The folder can be called anything.
    name: remoteUrl?.split('/').at(-1) ?? basename(repoPath),
    path: repoPath,
    summary: readReadme(repoPath).summary,
    remoteUrl,
    media,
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
