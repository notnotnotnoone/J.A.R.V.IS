import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { findProgram } from '../server/programs.ts';

const NAME = process.platform === 'win32' ? 'tool.cmd' : 'tool';

function folderWithTool(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis programs é '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, NAME), '');
  chmodSync(join(dir, NAME), 0o755);
  return dir;
}

test('finds a program in the first PATH folder that has it', (t) => {
  const [one, two] = [folderWithTool(t), folderWithTool(t)];
  const PATH = [join(one, 'missing'), one, two].join(delimiter);
  assert.equal(findProgram('tool', { PATH }), join(one, NAME));
});

test('never finds a program in the working directory', (t) => {
  const dir = folderWithTool(t);
  const before = process.cwd();
  process.chdir(dir);
  t.after(() => process.chdir(before));
  assert.equal(findProgram('tool', { PATH: ['', '.', 'relative'].join(delimiter) }), null);
  process.chdir(before);
});

test('skips a folder with the name of the program', (t) => {
  const dir = folderWithTool(t);
  mkdirSync(join(dir, NAME.replace('tool', 'folder')));
  assert.equal(findProgram('folder', { PATH: dir }), null);
  assert.equal(findProgram('tool', {}), null);
});
