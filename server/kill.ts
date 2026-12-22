import { spawn } from 'cross-spawn';
import type { ChildProcess } from 'node:child_process';

// Kills the child and everything it started. Outside Windows the child must have been spawned detached.
export function killTree(child: ChildProcess): Promise<void> {
  const { pid } = child;
  if (pid === undefined) return Promise.resolve();
  if (process.platform === 'win32') {
    return new Promise((done) => {
      spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
        .on('error', () => child.kill())
        .on('close', (code) => {
          if (code !== 0) child.kill();
          done();
        });
    });
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // The group is already gone.
  }
  return Promise.resolve();
}
