import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  INKLING_TWEET_V5_MODEL,
  INKLING_TWEET_V5_SYSTEM_PROMPT,
  TINKER_BASE_URL,
} from '../server/humanize.ts';
import {
  loadConfig,
  resolveTinkerApiKey,
  saveTinkerApiKey,
  tinkerKeyStatus,
} from '../server/config.ts';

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
    humanizer: { command: null, url: null, tinker: null },
  });
});

test('merges a partial file over the defaults', (t) => {
  const config = loadConfig(dirWith(t, '{"cooldownHours":{"hn":24},"humanizer":{"url":"http://127.0.0.1:9"}}'));
  assert.deepEqual(config.cooldownHours, { hn: 24, reddit: 168, x: 12 });
  assert.deepEqual(config.humanizer, { command: null, url: 'http://127.0.0.1:9', tinker: null });
  assert.equal(config.port, 4747);
});

test('names the file when the JSON is broken', (t) => {
  const dir = dirWith(t, '{"port": ');
  assert.throws(() => loadConfig(dir), /jarvis\.config\.json/);
});

test('reads a file saved with a byte order mark', (t) => {
  assert.equal(loadConfig(dirWith(t, '﻿{"port": 5000}')).port, 5000);
});

test('names the file and the setting when a value is wrong', (t) => {
  assert.throws(() => loadConfig(dirWith(t, '{"port": "4747"}')), /jarvis\.config\.json[\s\S]*port/);
  assert.throws(() => loadConfig(dirWith(t, 'null')), /jarvis\.config\.json/);
  assert.throws(() => loadConfig(dirWith(t, '{"prot": 1}')), /prot/);
});

test('defaults tinker humanizer settings to Inkling-2-Mini-tweet-v5', (t) => {
  const config = loadConfig(dirWith(t, '{"humanizer":{"tinker":{}}}'));
  assert.deepEqual(config.humanizer.tinker, {
    model: INKLING_TWEET_V5_MODEL,
    baseUrl: TINKER_BASE_URL,
    apiKeyEnv: 'TINKER_API_KEY',
    systemPrompt: INKLING_TWEET_V5_SYSTEM_PROMPT,
    temperature: 0.7,
    maxTokens: 512,
  });
});

test('saves, resolves, masks and clears the tinker API key in dataDir', (t) => {
  const dataDir = dirWith(t);
  const envKey = 'JARVIS_TEST_CFG_TINKER_KEY';
  delete process.env[envKey];

  assert.equal(resolveTinkerApiKey(dataDir, envKey), null);
  assert.deepEqual(tinkerKeyStatus(dataDir, envKey), { configured: false, source: null, hint: null });

  saveTinkerApiKey(dataDir, '  tk-secret-1234  ');
  assert.equal(resolveTinkerApiKey(dataDir, envKey), 'tk-secret-1234');
  assert.deepEqual(tinkerKeyStatus(dataDir, envKey), { configured: true, source: 'saved', hint: '••••1234' });

  process.env[envKey] = 'tk-env-9876';
  t.after(() => { delete process.env[envKey]; });
  assert.equal(resolveTinkerApiKey(dataDir, envKey), 'tk-env-9876');
  assert.deepEqual(tinkerKeyStatus(dataDir, envKey), { configured: true, source: 'env', hint: '••••9876' });

  saveTinkerApiKey(dataDir, null);
  delete process.env[envKey];
  assert.equal(resolveTinkerApiKey(dataDir, envKey), null);
});

test('the example file holds exactly the defaults', (t) => {
  const example = readFileSync(new URL('../jarvis.config.example.json', import.meta.url), 'utf8');
  const dir = dirWith(t, example);
  rmSync(join(dir, 'jarvis.config.json'));
  const defaults = loadConfig(dir);
  writeFileSync(join(dir, 'jarvis.config.json'), example);
  assert.deepEqual(loadConfig(dir), defaults);
});
