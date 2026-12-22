import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { loadConfig } from '../server/config.ts';

function dirWith(t: TestContext, file?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis config '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (file !== undefined) writeFileSync(join(dir, 'jarvis.config.json'), file);
  return dir;
}

test('returns defaults when there is no config file', (t) => {
  const dir = dirWith(t);
  assert.deepEqual(loadConfig(dir), {
    port: 4747,
    dataDir: resolve(dir, 'data'),
    claudeModel: null,
    cooldownHours: { hn: 72, reddit: 168, x: 12 },
    staleHours: 48,
    humanizer: { command: null, url: null },
  });
});

test('merges a partial file over the defaults', (t) => {
  const config = loadConfig(dirWith(t, '{"cooldownHours":{"hn":24},"humanizer":{"url":"http://127.0.0.1:9"}}'));
  assert.deepEqual(config.cooldownHours, { hn: 24, reddit: 168, x: 12 });
  assert.deepEqual(config.humanizer, { command: null, url: 'http://127.0.0.1:9' });
  assert.equal(config.port, 4747);
});

test('names the file when the JSON is broken', (t) => {
  const dir = dirWith(t, '{"port": ');
  assert.throws(() => loadConfig(dir), /jarvis\.config\.json/);
});
