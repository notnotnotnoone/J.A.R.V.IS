import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Config } from './types.ts';

export function loadConfig(dir: string): Config {
  const file = join(dir, 'jarvis.config.json');
  let own: Partial<Config> = {};
  if (existsSync(file)) {
    try {
      own = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      throw new Error(`Cannot read ${file}: ${(error as Error).message}`);
    }
  }
  return {
    port: 4747,
    claudeModel: null,
    staleHours: 48,
    ...own,
    dataDir: resolve(dir, own.dataDir ?? 'data'),
    cooldownHours: { hn: 72, reddit: 168, x: 12, ...own.cooldownHours },
    humanizer: { command: null, url: null, ...own.humanizer },
  };
}
