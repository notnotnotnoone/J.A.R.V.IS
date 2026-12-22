import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import type { Config } from './types.ts';

const hours = z.number().nonnegative();
const ConfigFile = z.strictObject({
  port: z.int().min(1).max(65535).default(4747),
  dataDir: z.string().min(1).default('data'),
  claudeModel: z.string().min(1).nullable().default(null),
  cooldownHours: z.strictObject({
    hn: hours.default(72), reddit: hours.default(168), x: hours.default(12),
  }).prefault({}),
  staleHours: hours.default(48),
  humanizer: z.strictObject({
    command: z.string().min(1).nullable().default(null), url: z.url().nullable().default(null),
  }).prefault({}),
});

export function loadConfig(dir: string): Config {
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
  return { ...parsed.data, dataDir: resolve(dir, parsed.data.dataDir) };
}
