import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { spawn } from 'cross-spawn';
import { loadConfig } from './config.ts';
import { finishInterruptedDrafts } from './drafts.ts';
import { createApp } from './http.ts';
import { createMcpHandler } from './mcp.ts';
import { startPolls } from './polls.ts';
import { findProgram } from './programs.ts';
import { createRunner } from './runner.ts';
import { Store } from './store.ts';
import { refreshRepo } from './track.ts';

function quit(message: string): never {
  console.error(message);
  process.exit(1);
}

function reveal(file: string): void {
  const windows = process.platform === 'win32';
  const [command, args] = windows
    // Explorer reads its own command line, so only the path may be quoted.
    ? ['explorer', [`/select,"${file}"`]]
    : process.platform === 'darwin' ? ['open', ['-R', file]] : ['xdg-open', [dirname(file)]];
  spawn(command, args, { stdio: 'ignore', detached: true, windowsVerbatimArguments: windows })
    .on('error', (error) => console.error(`Cannot open the file manager: ${error.message}`))
    .unref();
}

if (findProgram('git') === null) quit('Git is not installed or not on PATH');

const root = join(import.meta.dirname, '..');
let config;
try {
  config = loadConfig(root);
} catch (error) {
  quit((error as Error).message);
}

const store = new Store(join(config.dataDir, 'jarvis.db'));
const mcp = createMcpHandler({ store, config });
const runner = createRunner({ store, config, port: () => (server.address() as AddressInfo).port });
const server = createApp({
  store, config, root, onJob: runner.wake, activity: runner.activity, onActivity: runner.onActivity, mcp, reveal,
});

server.on('error', (error: NodeJS.ErrnoException) => {
  store.close();
  if (error.code === 'EADDRINUSE') quit(`Port ${config.port} is in use. Change "port" in jarvis.config.json`);
  quit(error.message);
});

server.listen(config.port, '127.0.0.1', () => {
  // Only now, so a second copy that cannot listen leaves the first one's jobs alone.
  store.failInterruptedJobs();
  finishInterruptedDrafts(store);
  for (const repo of store.listRepos()) refreshRepo(store, repo);
  console.log(`J.A.R.V.I.S. is at http://localhost:${(server.address() as AddressInfo).port}`);
});

const polls = startPolls({ store });

let quitting = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, async () => {
    if (quitting) process.exit(0);
    quitting = true;
    polls.stop();
    await runner.stop();
    store.close();
    process.exit(0);
  });
}
