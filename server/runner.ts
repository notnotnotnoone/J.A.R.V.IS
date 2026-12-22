import { spawn } from 'cross-spawn';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { killTree } from './kill.ts';
import { findProgram } from './programs.ts';
import { draftPrompt, pitchPrompt } from './prompts.ts';
import type { Store } from './store.ts';
import type { Config, Job, Repo } from './types.ts';

const TIMEOUT = 15 * 60_000;
// submit_draft waits up to 120 seconds for the humanizer.
const TOOL_TIMEOUT = '300000';
const MAX_ERROR = 300;
const NOT_INSTALLED = 'Claude Code is not installed or not on your PATH';
// How long a process that Claude left behind may keep the output open.
const GRACE = 5000;

interface Exit {
  code: number | null; stdout: string; stderr: string; failure: NodeJS.ErrnoException | null; timedOut: boolean;
}

interface Result { is_error?: unknown; result?: unknown }

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function parseResult(stdout: string): Result | null {
  try {
    const value = JSON.parse(stdout);
    return typeof value === 'object' && value !== null ? value : null;
  } catch {
    return null;
  }
}

// Why the run failed, or null if Claude says it went well.
function problem({ code, stdout, stderr, failure, timedOut }: Exit, timeoutMs: number): string | null {
  if (failure) {
    return failure.code === 'ENOENT' ? NOT_INSTALLED : failure.message;
  }
  const result = parseResult(stdout);
  const said = typeof result?.result === 'string' ? result.result.trim().slice(0, MAX_ERROR) : '';
  if (result?.is_error === true) return said || 'Claude sent no result';
  if (timedOut) {
    const minutes = Math.ceil(timeoutMs / 60_000);
    return `Claude took longer than ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  }
  if (code !== 0) {
    const line = stderr.trim().split('\n').pop()!.trim().slice(0, MAX_ERROR);
    return line || said || `Claude stopped with exit code ${code}`;
  }
  return result ? null : 'Claude sent no result';
}

export function createRunner(deps: {
  store: Store; config: Config; port: () => number;
  command?: { file: string; args: string[] };
  timeoutMs?: number;
}): { wake(): void; stop(): Promise<void> } {
  const { store, config, port, timeoutMs = TIMEOUT } = deps;
  let busy = false;
  let stopped = false;
  let running = Promise.resolve();
  let kill: (() => void) | null = null;

  const exists = (job: Job) => store.listJobs().some((other) => other.id === job.id);

  function claude(job: Job, repo: Repo, prompt: string, command: { file: string; args: string[] }): Promise<Exit> {
    mkdirSync(config.dataDir, { recursive: true });
    const mcpFile = join(config.dataDir, 'mcp.json');
    writeFileSync(mcpFile, JSON.stringify({
      mcpServers: { jarvis: { type: 'http', url: `http://127.0.0.1:${port()}/mcp` } },
    }));
    const args = [
      ...command.args, '-p', '--output-format', 'json', '--setting-sources', '', '--strict-mcp-config',
      '--mcp-config', mcpFile, '--tools', 'Read,Glob,Grep', 
      // Reading inside the repo needs no permission. Allowing Read here would open the whole disk.
      '--allowedTools', 'mcp__jarvis',
      ...(config.claudeModel ? ['--model', config.claudeModel] : []),
    ];

    const gitSettings = Number(process.env.GIT_CONFIG_COUNT) || 0;
    return new Promise((done) => {
      const child = spawn(command.file, args, {
        cwd: repo.path,
        env: {
          ...process.env,
          MCP_TOOL_TIMEOUT: TOOL_TIMEOUT,
          // Stops Windows from running programs out of the repo folder.
          NoDefaultCurrentDirectoryInExePath: '1',
          // Stops git from running a program that the repo's own config names.
          GIT_CONFIG_COUNT: String(gitSettings + 1),
          [`GIT_CONFIG_KEY_${gitSettings}`]: 'core.fsmonitor',
          [`GIT_CONFIG_VALUE_${gitSettings}`]: 'false',
        },
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: 'pipe',
      });
      const exit: Exit = { code: null, stdout: '', stderr: '', failure: null, timedOut: false };
      let killing = false;
      const end = () => {
        if (killing) return;
        killing = true;
        // A process that escaped the tree may hold the pipes open, and 'close' waits for them.
        void killTree(child).then(() => {
          child.stdout!.destroy();
          child.stderr!.destroy();
        });
      };
      kill = end;
      const timer = setTimeout(() => {
        exit.timedOut = true;
        end();
      }, timeoutMs);
      // A repo can be removed while Claude is working on it, and its jobs go with it.
      const unwatch = store.onChange(() => {
        if (!exists(job)) end();
      });
      child.stdout!.setEncoding('utf8').on('data', (chunk) => { exit.stdout += chunk; });
      child.stderr!.setEncoding('utf8').on('data', (chunk) => { exit.stderr += chunk; });
      // Claude may exit before reading the whole prompt. How it exited says what happened.
      child.stdin!.on('error', () => {});
      child.on('error', (error) => {
        // An error after the process started is a failed kill, not a failed run.
        if (child.pid === undefined) exit.failure = error;
      });
      child.on('exit', () => {
        setTimeout(() => {
          child.stdout!.destroy();
          child.stderr!.destroy();
        }, GRACE).unref();
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        unwatch();
        kill = null;
        done({ ...exit, code });
      });
      child.stdin!.end(prompt);
    });
  }

  // Why the job failed, or null if it did what it was for.
  async function attempt(job: Job, repo: Repo): Promise<string | null> {
    if (!isFolder(repo.path)) return `The folder is gone: ${repo.path}`;
    const file = deps.command?.file ?? findProgram('claude');
    if (file === null) return NOT_INSTALLED;
    const campaign = job.kind === 'draft' ? store.getCampaign(job.campaignId!)! : null;
    const before = store.listCampaigns(repo.id).length;
    store.setJob(job.id, { status: 'running' });
    const exit = await claude(job, repo, campaign ? draftPrompt(repo, campaign) : pitchPrompt(repo), {
      file, args: deps.command?.args ?? [],
    });
    if (stopped || !exists(job)) return null;
    const error = problem(exit, timeoutMs);
    if (error !== null) return error;
    if (campaign) {
      return store.listPosts(campaign.id).some((post) => post.status === 'drafting')
        ? 'Claude finished without drafting every post' : null;
    }
    return store.listCampaigns(repo.id).length > before ? null : 'Claude finished without pitching anything';
  }

  async function drain(): Promise<void> {
    busy = true;
    try {
      for (let job; !stopped && (job = store.nextQueuedJob());) {
        let error: string | null;
        try {
          error = await attempt(job, store.getRepo(job.repoId)!);
        } catch (thrown) {
          error = (thrown as Error).message;
        }
        // After stop() the store may be closed. The next start marks the job as interrupted.
        if (stopped || !exists(job)) continue;
        store.setJob(job.id, error === null ? { status: 'done' } : { status: 'failed', error });
      }
    } finally {
      busy = false;
    }
  }

  return {
    wake() {
      if (busy || stopped) return;
      running = drain().catch((error) => console.error(error));
    },
    async stop() {
      stopped = true;
      kill?.();
      await running;
    },
  };
}
