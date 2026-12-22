import { spawn } from 'cross-spawn';
import type { ChildProcess } from 'node:child_process';
import type { Config } from './types.ts';

export type Humanize = (text: string) => Promise<string>;

const TIMEOUT = 120_000;

// The command runs in a shell, so killing only the shell would leave the real program running.
function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
      .on('error', () => child.kill());
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // The group is already gone.
  }
}

function runCommand(command: string, text: string, timeoutMs: number): Promise<string> {
  return new Promise((done, fail) => {
    const child = spawn(command, [], {
      shell: true,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let output = '';
    const timer = setTimeout(() => {
      killTree(child);
      child.stdin!.destroy();
      child.stdout!.destroy();
      fail(new Error('The humanizer took too long'));
    }, timeoutMs);
    child.stdout!.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
    // A command that exits before reading everything breaks the pipe. Its exit code says if it worked.
    child.stdin!.on('error', () => {});
    child.on('error', (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) done(output.trim());
      else fail(new Error(`The humanizer stopped with exit code ${code}`));
    });
    child.stdin!.end(text);
  });
}

async function post(url: string, text: string, timeoutMs: number): Promise<string> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`The humanizer answered ${response.status}`);
  const reply = await response.json() as { text?: unknown } | null;
  if (typeof reply?.text !== 'string') throw new Error('The humanizer sent no text');
  return reply.text;
}

export function makeHumanizer(c: Config['humanizer'], timeoutMs = TIMEOUT): Humanize | null {
  const { command, url } = c;
  if (command) return (text) => runCommand(command, text, timeoutMs);
  if (url) return (text) => post(url, text, timeoutMs);
  return null;
}
