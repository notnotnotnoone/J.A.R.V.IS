import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

const WINDOWS = process.platform === 'win32';

function runnable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (!WINDOWS) accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// The full path of a program on PATH, or null. Windows looks in the working directory before PATH,
// so a repo with its own git.exe or claude.cmd would have it run. Always start programs by this path.
export function findProgram(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const endings = WINDOWS ? ['.com', '.exe', '.bat', '.cmd'] : [''];
  for (const entry of (env.PATH ?? env.Path ?? '').split(delimiter)) {
    const folder = entry.replace(/^"(.*)"$/, '$1');
    if (!isAbsolute(folder)) continue;
    for (const ending of endings) {
      const path = join(folder, name + ending);
      if (runnable(path)) return path;
    }
  }
  return null;
}
