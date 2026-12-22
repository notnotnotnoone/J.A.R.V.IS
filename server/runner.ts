import { spawn } from 'cross-spawn';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { killTree } from './kill.ts';
import { findProgram } from './programs.ts';
import { draftPrompt, pitchPrompt } from './prompts.ts';
import type { Store } from './store.ts';
import type { ActivityEntry, ActivityKind, Config, Job, JobActivity, Repo } from './types.ts';

const TIMEOUT = 15 * 60_000;
// submit_draft waits up to 120 seconds for the humanizer.
const TOOL_TIMEOUT = '300000';
const MAX_ERROR = 300;
const MAX_ENTRIES = 100;
const MAX_TEXT = 240;
const NOT_INSTALLED = 'Claude Code is not installed or not on your PATH';
// How long a process that Claude left behind may keep the output open.
const GRACE = 5000;

interface Exit {
  code: number | null;
  stdout: string;
  stderr: string;
  result: Result | null;
  failure: NodeJS.ErrnoException | null;
  timedOut: boolean;
}

interface Result { is_error?: unknown; result?: unknown }

function clip(value: string, max = MAX_TEXT): string {
  const text = value.trim().replace(/\s+/g, ' ');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function shortPath(value: unknown): string {
  if (typeof value !== 'string' || !value) return '';
  const parts = value.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts.length > 2 ? parts.slice(-2).join('/') : parts.join('/');
}

function describeTool(name: string, input: Record<string, unknown> | null): string {
  const clean = name.startsWith('mcp__jarvis__') ? name.slice('mcp__jarvis__'.length) : name;
  if (!input) return clean;
  if (clean === 'Read') return `Read ${shortPath(input.file_path ?? input.path)}`.trim();
  if (clean === 'Glob') return `Glob ${typeof input.pattern === 'string' ? clip(input.pattern, 80) : ''}`.trim();
  if (clean === 'Grep') return `Grep ${typeof input.pattern === 'string' ? clip(input.pattern, 80) : ''}`.trim();
  if (clean === 'get_repo' && typeof input.repo === 'string') return `get_repo ${input.repo}`;
  if (clean === 'pitch_campaigns') {
    const count = Array.isArray(input.pitches) ? input.pitches.length : null;
    return count === null ? 'pitch_campaigns' : `pitch_campaigns (${count} ${count === 1 ? 'pitch' : 'pitches'})`;
  }
  if (clean === 'submit_draft' && input.postId !== undefined) return `submit_draft #${input.postId}`;
  return clean;
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isResultObject(value: Record<string, unknown>): boolean {
  return value.type === 'result' || ('is_error' in value && !('type' in value)) || ('result' in value && !('type' in value));
}

function parseLine(line: string): Record<string, unknown> | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const value: unknown = JSON.parse(trimmed);
    return typeof value === 'object' && value !== null ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

// Why the run failed, or null if Claude says it went well.
function problem({ code, result, stderr, failure, timedOut }: Exit, timeoutMs: number): string | null {
  if (failure) {
    return failure.code === 'ENOENT' ? NOT_INSTALLED : failure.message;
  }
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

export interface Runner {
  wake(): void;
  stop(): Promise<void>;
  activity(): JobActivity | null;
  onActivity(listener: () => void): () => void;
}

export function createRunner(deps: {
  store: Store; config: Config; port: () => number;
  command?: { file: string; args: string[] };
  timeoutMs?: number;
}): Runner {
  const { store, config, port, timeoutMs = TIMEOUT } = deps;
  let busy = false;
  let stopped = false;
  let running = Promise.resolve();
  let kill: (() => void) | null = null;
  let current: JobActivity | null = null;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) listener();
  };

  const push = (kind: ActivityKind, text: string) => {
    if (!current) return;
    const clean = clip(text);
    if (!clean) return;
    const entry: ActivityEntry = { at: Date.now(), kind, text: clean };
    current.entries.push(entry);
    if (current.entries.length > MAX_ENTRIES) current.entries.shift();
    emit();
  };

  const exists = (job: Job) => store.listJobs().some((other) => other.id === job.id);

  function recordEvent(event: Record<string, unknown>, onResult: (r: Result) => void): void {
    if (isResultObject(event)) {
      onResult(event);
      return;
    }
    if (event.type === 'system' && event.subtype === 'init') {
      const model = typeof event.model === 'string' ? event.model : '';
      push('status', model ? `Connected (${model})` : 'Connected');
      return;
    }
    if (event.type === 'assistant') {
      const message = event.message as { content?: unknown } | undefined;
      if (!Array.isArray(message?.content)) return;
      for (const block of message.content) {
        if (typeof block !== 'object' || block === null) continue;
        const part = block as Record<string, unknown>;
        if (part.type === 'tool_use' && typeof part.name === 'string') {
          const input = typeof part.input === 'object' && part.input !== null ? part.input as Record<string, unknown> : null;
          push('tool', describeTool(part.name, input));
        } else if (part.type === 'text' && typeof part.text === 'string') {
          push('text', part.text);
        }
      }
    }
  }

  function claude(job: Job, repo: Repo, prompt: string, command: { file: string; args: string[] }): Promise<Exit> {
    mkdirSync(config.dataDir, { recursive: true });
    const mcpFile = join(config.dataDir, 'mcp.json');
    writeFileSync(mcpFile, JSON.stringify({
      mcpServers: { jarvis: { type: 'http', url: `http://127.0.0.1:${port()}/mcp` } },
    }));
    const args = [
      ...command.args, '-p', '--output-format', 'stream-json', '--verbose', '--setting-sources', '', '--strict-mcp-config',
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
      const exit: Exit = { code: null, stdout: '', stderr: '', result: null, failure: null, timedOut: false };
      let stdoutBuf = '';
      let stderrBuf = '';
      const handleStdoutLine = (line: string) => {
        const event = parseLine(line);
        if (event) recordEvent(event, (r) => { exit.result = r; });
      };
      const handleStderrLine = (line: string) => {
        const trimmed = line.trim();
        if (trimmed) push('error', trimmed);
      };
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
      child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
        exit.stdout += chunk;
        stdoutBuf += chunk;
        const lines = stdoutBuf.split('\n');
        stdoutBuf = lines.pop()!;
        for (const line of lines) handleStdoutLine(line);
      });
      child.stderr!.setEncoding('utf8').on('data', (chunk: string) => {
        exit.stderr += chunk;
        stderrBuf += chunk;
        const lines = stderrBuf.split('\n');
        stderrBuf = lines.pop()!;
        for (const line of lines) handleStderrLine(line);
      });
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
        if (stdoutBuf.trim()) handleStdoutLine(stdoutBuf);
        if (stderrBuf.trim()) handleStderrLine(stderrBuf);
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
    const doing = campaign ? `drafting ${repo.name} ${campaign.label}` : `pitching ${repo.name}`;
    current = {
      jobId: job.id,
      doing,
      startedAt: Date.now(),
      finishedAt: null,
      status: 'running',
      entries: [],
    };
    push('status', `Started ${doing}`);
    const before = store.listCampaigns(repo.id).length;
    store.setJob(job.id, { status: 'running' });
    const exit = await claude(job, repo, campaign ? draftPrompt(repo, campaign) : pitchPrompt(repo, job.pitchStyle ?? 'general'), {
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
        if (current && current.jobId === job.id) {
          current.status = error === null ? 'done' : 'failed';
          current.finishedAt = Date.now();
          push(error === null ? 'status' : 'error', error ?? 'Finished');
        }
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
    activity() {
      if (!current) return null;
      return { ...current, entries: [...current.entries] };
    },
    onActivity(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
