import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import {
  INKLING_TWEET_V5_MODEL,
  INKLING_TWEET_V5_SYSTEM_PROMPT,
  TINKER_BASE_URL,
} from './humanize.ts';
import type { Config } from './types.ts';

const hours = z.number().nonnegative();
export const TinkerConfig = z.strictObject({
  model: z.string().min(1).default(INKLING_TWEET_V5_MODEL),
  baseUrl: z.url().default(TINKER_BASE_URL),
  apiKeyEnv: z.string().min(1).default('TINKER_API_KEY'),
  systemPrompt: z.string().min(1).default(INKLING_TWEET_V5_SYSTEM_PROMPT),
  temperature: z.number().min(0).max(2).default(0.7),
  maxTokens: z.int().min(1).max(4096).default(512),
});
export const ConfigFile = z.strictObject({
  port: z.int().min(1).max(65535).default(4747),
  dataDir: z.string().min(1).default('data'),
  claudeModel: z.string().min(1).nullable().default(null),
  cooldownHours: z.strictObject({
    hn: hours.default(72), reddit: hours.default(168), x: hours.default(12),
  }).prefault({}),
  staleHours: hours.default(48),
  humanizer: z.strictObject({
    command: z.string().min(1).nullable().default(null),
    url: z.url().nullable().default(null),
    tinker: TinkerConfig.nullable().default(null),
  }).prefault({}),
});

export type RawConfig = z.infer<typeof ConfigFile>;

export function loadRawConfig(dir: string): RawConfig {
  const file = join(dir, 'jarvis.config.json');
  let parsed;
  try {
    // Windows PowerShell saves UTF-8 files with a byte order mark.
    const text = existsSync(file) ? readFileSync(file, 'utf8').replace(/^﻿/, '') : '{}';
    parsed = ConfigFile.safeParse(JSON.parse(text));
  } catch (error) {
    throw new Error(`Cannot read ${file}: ${(error as Error).message}`);
  }
  if (!parsed.success) throw new Error(`Cannot use ${file}:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

export function loadConfig(dir: string): Config {
  const raw = loadRawConfig(dir);
  return { ...raw, dataDir: resolve(dir, raw.dataDir) };
}

export function saveConfigFile(dir: string, raw: RawConfig): void {
  const file = join(dir, 'jarvis.config.json');
  writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
}

interface SecretsFile {
  tinkerApiKey?: string;
}

function secretsPath(dataDir: string): string {
  return join(dataDir, 'secrets.json');
}

export function loadSecrets(dataDir: string): SecretsFile {
  const file = secretsPath(dataDir);
  if (!existsSync(file)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
    if (typeof parsed !== 'object' || parsed === null) return {};
    const record = parsed as Record<string, unknown>;
    return typeof record.tinkerApiKey === 'string' && record.tinkerApiKey.trim()
      ? { tinkerApiKey: record.tinkerApiKey.trim() }
      : {};
  } catch {
    return {};
  }
}

export function saveTinkerApiKey(dataDir: string, apiKey: string | null): void {
  const current = loadSecrets(dataDir);
  const next: SecretsFile = { ...current };
  if (apiKey && apiKey.trim()) next.tinkerApiKey = apiKey.trim();
  else delete next.tinkerApiKey;
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(secretsPath(dataDir), `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
}

export function resolveTinkerApiKey(dataDir: string, apiKeyEnv = 'TINKER_API_KEY'): string | null {
  const envVal = process.env[apiKeyEnv]?.trim();
  if (envVal) return envVal;
  return loadSecrets(dataDir).tinkerApiKey ?? null;
}

function maskKey(key: string): string {
  const tail = key.length > 4 ? key.slice(-4) : '';
  return `••••${tail}`;
}

export function tinkerKeyStatus(
  dataDir: string,
  apiKeyEnv = 'TINKER_API_KEY',
): { configured: boolean; source: 'env' | 'saved' | null; hint: string | null } {
  const envVal = process.env[apiKeyEnv]?.trim();
  if (envVal) return { configured: true, source: 'env', hint: maskKey(envVal) };
  const saved = loadSecrets(dataDir).tinkerApiKey;
  if (saved) return { configured: true, source: 'saved', hint: maskKey(saved) };
  return { configured: false, source: null, hint: null };
}
