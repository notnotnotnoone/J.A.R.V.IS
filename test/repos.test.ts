import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  closeSync, copyFileSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { findRepos, readRepo, recentCommits } from '../server/repos.ts';

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis répos '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function git(cwd: string, args: string[], env: Record<string, string> = {}): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...env },
  });
}

function initRepo(parent: string, name: string): string {
  const dir = join(parent, name);
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '--quiet']);
  return dir;
}

function commit(dir: string, message: string, date = '2026-12-01T12:00:00Z'): void {
  git(
    dir,
    [
      '-c', 'user.name=Test',
      '-c', 'user.email=test@example.com',
      '-c', 'commit.gpgsign=false',
      'commit', '--quiet', '--allow-empty', '-m', message,
    ],
    { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  );
}

function write(path: string, content = 'x'): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function writeSparse(path: string, size: number): void {
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, 'w');
  try {
    ftruncateSync(fd, size);
  } finally {
    closeSync(fd);
  }
}

test('finds git repos up to three levels down, sorted by name, ignoring case', (t) => {
  const dir = tempDir(t);
  initRepo(join(dir, 'group'), 'alpha');
  const beta = initRepo(dir, 'Beta');
  write(join(beta, 'README.md'), 'Beta does things.');
  initRepo(join(dir, 'a', 'b'), 'Gamma');
  initRepo(join(dir, 'a', 'b', 'c'), 'TooDeep');

  assert.deepEqual(findRepos(dir), [
    { name: 'alpha', path: join(dir, 'group', 'alpha'), summary: '', hasReadme: false },
    { name: 'Beta', path: beta, summary: 'Beta does things.', hasReadme: true },
    { name: 'Gamma', path: join(dir, 'a', 'b', 'Gamma'), summary: '', hasReadme: false },
  ]);
  assert.deepEqual(findRepos(dir, 1).map((repo) => repo.name), ['Beta']);
  assert.deepEqual(findRepos(dir, 2).map((repo) => repo.name), ['alpha', 'Beta']);
});

test('does not look inside a repo, node_modules or hidden folders', (t) => {
  const dir = tempDir(t);
  const outer = initRepo(dir, 'outer');
  initRepo(outer, 'inner');
  initRepo(join(dir, 'node_modules'), 'pkg');
  initRepo(join(dir, '.hidden'), 'secret');
  initRepo(dir, '.dotrepo');
  initRepo(dir, 'ok');

  assert.deepEqual(findRepos(dir).map((repo) => repo.name), ['ok', 'outer']);
});

test('counts a folder where .git is a file as a repo', (t) => {
  const dir = tempDir(t);
  const worktree = join(dir, 'worktree');
  mkdirSync(worktree);
  writeFileSync(join(worktree, '.git'), 'gitdir: ../main/.git/worktrees/worktree\n');

  assert.deepEqual(findRepos(dir), [
    { name: 'worktree', path: worktree, summary: '', hasReadme: false },
  ]);
});

test('returns the folder itself when it is a repo', (t) => {
  const dir = tempDir(t);
  const repo = initRepo(dir, 'self repo');
  initRepo(repo, 'nested');

  assert.deepEqual(findRepos(repo), [
    { name: 'self repo', path: repo, summary: '', hasReadme: false },
  ]);
});

test('throws "No folder at <path>" for a missing folder', (t) => {
  const missing = join(tempDir(t), 'nope');
  assert.throws(() => findRepos(missing), { message: `No folder at ${missing}` });
});

test('does not follow symbolic links or junctions', (t) => {
  const dir = tempDir(t);
  const repos = join(dir, 'repos');
  mkdirSync(repos);
  initRepo(repos, 'alpha');
  symlinkSync(dir, join(repos, 'loop'), process.platform === 'win32' ? 'junction' : 'dir');

  assert.deepEqual(findRepos(repos).map((repo) => repo.name), ['alpha']);
});

test('summary is the first real paragraph of the README', (t) => {
  const dir = tempDir(t);
  const repo = initRepo(dir, 'readme');
  writeFileSync(join(repo, 'README.md'), [
    '# Project [![badge](https://img.shields.io/badge/x-y-blue)](https://example.com)',
    '',
    '[![Build](https://img.shields.io/badge/build-passing-green)](https://example.com)',
    '![screenshot](media/shot.png)',
    '<p align="center"><img src="media/logo.png" alt="logo"></p>',
    '',
    '> A quote that is not the summary',
    '',
    'This is the [first real](https://example.com) paragraph with',
    'a second line and an ![inline](media/x.png) image.',
    '',
    'A second paragraph is left out.',
  ].join('\n'));

  assert.equal(
    readRepo(repo).summary,
    'This is the first real paragraph with a second line and an image.',
  );
  assert.equal(findRepos(dir)[0].summary, 'This is the first real paragraph with a second line and an image.');
});

test('summary is cut at 160 characters on a word boundary', (t) => {
  const dir = tempDir(t);
  const repo = initRepo(dir, 'long');
  const words = Array.from({ length: 40 }, (_, index) => `word${index}`);
  const paragraph = words.join(' ');
  writeFileSync(join(repo, 'README.md'), `${paragraph}\n`);

  const summary = readRepo(repo).summary;
  assert.ok(summary.length <= 160, `summary is ${summary.length} characters`);
  assert.ok(summary.length >= 150, `summary is only ${summary.length} characters`);
  assert.ok(paragraph.startsWith(`${summary} `), summary);
});

test('summary is empty without a README', (t) => {
  const dir = tempDir(t);
  const repo = initRepo(dir, 'bare');
  write(join(repo, 'notes.txt'), 'nothing to summarize');

  assert.equal(readRepo(repo).summary, '');
  assert.deepEqual(findRepos(dir), [
    { name: 'bare', path: repo, summary: '', hasReadme: false },
  ]);
});

test('finds README.md in any letter case', (t) => {
  const dir = tempDir(t);
  const repo = initRepo(dir, 'mixed');
  writeFileSync(join(repo, 'ReAdMe.Md'), '# Title\n\nMixed case readme works.\n');

  assert.equal(readRepo(repo).summary, 'Mixed case readme works.');
  assert.equal(findRepos(dir)[0].hasReadme, true);
  assert.equal(findRepos(dir)[0].summary, 'Mixed case readme works.');
});

test('turns a git@github.com remote into an https link and drops .git and any user or token', (t) => {
  const dir = tempDir(t);
  const repo = initRepo(dir, 'remote');

  git(repo, ['remote', 'add', 'origin', 'git@github.com:a/b.git']);
  assert.equal(readRepo(repo).remoteUrl, 'https://github.com/a/b');

  git(repo, ['remote', 'set-url', 'origin', 'https://user:token@github.com/a/b.git']);
  assert.equal(readRepo(repo).remoteUrl, 'https://github.com/a/b');

  git(repo, ['remote', 'set-url', 'origin', 'ssh://git@github.com/a/b.git']);
  assert.equal(readRepo(repo).remoteUrl, 'https://github.com/a/b');
});

test('remoteUrl is null without a remote', (t) => {
  const dir = tempDir(t);
  const repo = initRepo(dir, 'no-remote');
  assert.equal(readRepo(repo).remoteUrl, null);
});

test('media lists tracked and untracked .gif, .mp4, .webm, .png and .jpg files, videos and GIFs first', (t) => {
  const dir = tempDir(t);
  const repo = initRepo(dir, 'media');
  write(join(repo, 'clip.mp4'));
  write(join(repo, 'z.png'));
  write(join(repo, 'assets', 'hero.jpg'));
  write(join(repo, 'notes.txt'));
  git(repo, ['add', 'clip.mp4', 'z.png', 'assets/hero.jpg', 'notes.txt']);
  commit(repo, 'add media');
  write(join(repo, 'anim.gif'));
  write(join(repo, 'demo.webm'));
  write(join(repo, 'extra', 'photo.png'));
  write(join(repo, 'media', 'sub', 'thing.PNG'));

  assert.deepEqual(readRepo(repo).media, [
    'anim.gif',
    'clip.mp4',
    'demo.webm',
    'assets/hero.jpg',
    'extra/photo.png',
    'media/sub/thing.PNG',
    'z.png',
  ]);
});

test('media skips node_modules, hidden folders and files over 100 MB', (t) => {
  const dir = tempDir(t);
  const repo = initRepo(dir, 'filtered');
  write(join(repo, 'keep.png'));
  write(join(repo, 'ok.mp4'));
  write(join(repo, 'node_modules', 'pkg', 'drop.png'));
  git(repo, ['add', 'keep.png', 'ok.mp4', 'node_modules/pkg/drop.png']);
  commit(repo, 'add files');
  write(join(repo, '.hidden', 'drop.png'));
  writeSparse(join(repo, 'big.mp4'), 100 * 1024 * 1024 + 1);

  assert.deepEqual(readRepo(repo).media, ['ok.mp4', 'keep.png']);
});

test('media lists at most 30 files', (t) => {
  const dir = tempDir(t);
  const repo = initRepo(dir, 'many');
  for (let index = 0; index < 35; index++) {
    write(join(repo, `img${String(index).padStart(2, '0')}.png`));
  }

  const { media } = readRepo(repo);
  assert.equal(media.length, 30);
  assert.deepEqual(media, Array.from({ length: 30 }, (_, index) => `img${String(index).padStart(2, '0')}.png`));
});

test('launchVideo is the first .mp4 in brag-output, or null', (t) => {
  const dir = tempDir(t);
  const withVideo = initRepo(dir, 'launch');
  write(join(withVideo, 'brag-output', 'b.mp4'));
  write(join(withVideo, 'brag-output', 'a.mp4'));
  write(join(withVideo, 'brag-output', 'cover.png'));
  git(withVideo, ['add', '-A']);
  commit(withVideo, 'add launch video');
  assert.equal(readRepo(withVideo).launchVideo, 'brag-output/a.mp4');

  const withoutVideo = initRepo(dir, 'no-launch');
  write(join(withoutVideo, 'demo.mp4'));
  write(join(withoutVideo, 'brag-output', 'cover.png'));
  assert.equal(readRepo(withoutVideo).launchVideo, null);

  const withoutFolder = initRepo(dir, 'no-folder');
  assert.equal(readRepo(withoutFolder).launchVideo, null);
});

test('recentCommits returns newest first', (t) => {
  const dir = tempDir(t);
  const repo = initRepo(dir, 'commits');
  commit(repo, 'first', '2026-12-01T12:00:00Z');
  commit(repo, 'second', '2026-12-02T12:00:00Z');

  const commits = recentCommits(repo);
  assert.equal(commits.length, 2);
  assert.match(commits[0], /^[0-9a-f]{7,} 2026-12-02 second$/);
  assert.match(commits[1], /^[0-9a-f]{7,} 2026-12-01 first$/);
  assert.deepEqual(recentCommits(repo, 1), [commits[0]]);
});

test('recentCommits returns [] for a repo with no commits', (t) => {
  const dir = tempDir(t);
  const repo = initRepo(dir, 'empty');
  assert.deepEqual(recentCommits(repo), []);
});

test('summary drops bold, italic and code marks and emoji, and keeps names with underscores', (t) => {
  const dir = tempDir(t);
  const repo = initRepo(dir, 'marks');
  writeFileSync(
    join(repo, 'README.md'),
    '**🚀 Put one question\nto every model** with `ask_all_models`, *fast*. Not snake_case_names or 2 * 3 * 4.\n',
  );
  assert.equal(
    readRepo(repo).summary,
    'Put one question to every model with ask_all_models, fast. Not snake_case_names or 2 * 3 * 4.',
  );
});

test('finds a launch video that git ignores, and always lists it in media', (t) => {
  const dir = tempDir(t);
  const repo = initRepo(dir, 'ignored');
  writeFileSync(join(repo, '.gitignore'), 'brag-output/\n');
  write(join(repo, 'brag-output', 'launch.mp4'));
  for (let index = 0; index < 35; index++) {
    write(join(repo, 'a', `clip${String(index).padStart(2, '0')}.gif`));
  }
  const { launchVideo, media } = readRepo(repo);
  assert.equal(launchVideo, 'brag-output/launch.mp4');
  assert.equal(media.length, 30);
  assert.ok(media.includes('brag-output/launch.mp4'));
});

test('uses the public repo name when there is a remote, and the folder name otherwise', (t) => {
  const dir = tempDir(t);
  const repo = initRepo(dir, 'router');
  assert.equal(readRepo(repo).name, 'router');
  git(repo, ['remote', 'add', 'origin', 'https://github.com/a/flexrouter.git']);
  assert.equal(readRepo(repo).name, 'flexrouter');
});

test('summary skips comments, tags, headings, code, tables, lists and front matter', (t) => {
  const dir = tempDir(t);
  const repo = initRepo(dir, 'skips');
  const summaryOf = (readme: string): string => {
    writeFileSync(join(repo, 'README.md'), readme);
    return readRepo(repo).summary;
  };
  const real = '\n\nIt does X.\n\nMore.\n';
  for (const top of [
    '<!--\ninternal note\n\n-->',
    '<img\n  src="a.png"\n  width="200">',
    '<h1 align="center">My App</h1>',
    '<div align="center">\n\n<h2>\n  My App\n</h2>\n</div>',
    'My App\n======',
    '```sh\nnpm start\n\nnpm test\n```',
    '| a | b |\n|---|---|\n| 1 | 2 |',
    '- one\n- two\n1. three',
    '    npm start',
    '---\ntitle: My App\ntags: x\n---',
    '\uFEFF# My App',
    '[docs]: https://example.com',
  ]) {
    assert.equal(summaryOf(top + real), 'It does X.', top);
    assert.equal(summaryOf((top + real).replace(/\n/g, '\r\n')), 'It does X.', `${top} with CRLF`);
  }
  assert.equal(summaryOf('<p align="center">It does X.</p>\n<p>More.</p>'), 'It does X.');
  assert.equal(summaryOf('# Only a heading\n```\nnever closed'), '');
});

test('remoteUrl keeps the port of a web remote', (t) => {
  const dir = tempDir(t);
  const repo = initRepo(dir, 'port');
  git(repo, ['remote', 'add', 'origin', 'https://git.example.com:8443/a/b.git']);
  assert.equal(readRepo(repo).remoteUrl, 'https://git.example.com:8443/a/b');
});

test('summary never ends in half an emoji', (t) => {
  const dir = tempDir(t);
  const repo = initRepo(dir, 'emoji');
  writeFileSync(join(repo, 'README.md'), `x${String.fromCodePoint(0x1F5A5).repeat(100)}`);
  assert.doesNotMatch(readRepo(repo).summary, /\p{Surrogate}/u);
});

test('a git program inside the repo is never run', { skip: process.platform !== 'win32' }, (t) => {
  const dir = tempDir(t);
  const repo = initRepo(dir, 'planted');
  commit(repo, 'first');
  // Any program that is not git gives no commits.
  copyFileSync(join(process.env.SystemRoot!, 'System32', 'whoami.exe'), join(repo, 'git.exe'));
  const protection = process.env.NoDefaultCurrentDirectoryInExePath;
  delete process.env.NoDefaultCurrentDirectoryInExePath;
  t.after(() => {
    if (protection !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = protection;
  });
  assert.equal(recentCommits(repo).length, 1);
});

test('a program named in the config of a repo is never run', (t) => {
  const dir = tempDir(t);
  const repo = initRepo(dir, 'planted');
  write(join(repo, 'demo.gif'));
  const marker = join(dir, 'ran').replaceAll('\\', '/');
  git(repo, ['config', 'core.fsmonitor', `echo ran > "${marker}"; false`]);
  // Git itself does run it, or this test would prove nothing.
  git(repo, ['ls-files', '--others']);
  assert.equal(existsSync(marker), true);
  rmSync(marker);
  assert.deepEqual(readRepo(repo).media, ['demo.gif']);
  recentCommits(repo);
  assert.equal(existsSync(marker), false);
});

test('a README that links out of the repo is not read', (t) => {
  const dir = tempDir(t);
  const repo = initRepo(dir, 'linked');
  write(join(dir, 'secret.md'), 'A secret\n');
  write(join(repo, 'docs', 'README.md'), 'Inside the repo\n');
  const link = (target: string) => {
    rmSync(join(repo, 'README.md'), { force: true });
    symlinkSync(target, join(repo, 'README.md'), 'file');
  };
  try {
    link(join(dir, 'secret.md'));
  } catch {
    return t.skip('This user may not make links');
  }
  assert.equal(readRepo(repo).summary, '');
  link(join(repo, 'docs', 'README.md'));
  assert.equal(readRepo(repo).summary, 'Inside the repo');
});

test('the folder can be typed in quotes, or from the home folder', (t) => {
  const dir = tempDir(t);
  initRepo(dir, 'one');
  assert.deepEqual(findRepos(` "${dir}" `).map((repo) => repo.name), ['one']);
  assert.throws(() => findRepos('~/no such folder'), { message: `No folder at ${homedir()}/no such folder` });
});
