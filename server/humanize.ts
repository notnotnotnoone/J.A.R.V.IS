import { spawn } from 'cross-spawn';
import { killTree } from './kill.ts';
import type { Config, TinkerHumanizerConfig } from './types.ts';

export type Humanize = (text: string) => Promise<string>;

export const TINKER_BASE_URL = 'https://serving.thinkingmachines.dev/prod/oai/api/v1';
export const INKLING_TWEET_V5_CHECKPOINT =
  'tinker://480f3ca7-0631-533b-9ae8-adc357c500ed:train:0/sampler_weights/unbiased_writer_v5-rest-final';
export const INKLING_TWEET_V5_MODEL =
  `thinkingmachines/Inkling-2-Mini:peft:65536:free;${INKLING_TWEET_V5_CHECKPOINT}`;
export const INKLING_TWEET_V5_SYSTEM_PROMPT =
  "Turn a short rough spark into a tweet that sounds completely like a real person typing on X. Keep it sharp, direct, and natural — never like a marketer, AI assistant, or LinkedIn post. Stay faithful to the actual point and facts in the spark without inventing numbers, models, URLs, or @handles. Hard rules: no 'not X, it's Y' antithesis, no 'The #1 reason...', 'What if you...', 'Why? Because...', 'Here's how...', 'Fix:', em-dashes, or hashtags. Output only the tweet.";

const TIMEOUT = 120_000;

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
      // The command runs in a shell, so killing only the shell would leave the real program running.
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

async function callTinker(
  tinker: TinkerHumanizerConfig,
  text: string,
  timeoutMs: number,
  getApiKey?: () => string | null,
): Promise<string> {
  const apiKey = process.env[tinker.apiKeyEnv]?.trim() || getApiKey?.()?.trim();
  if (!apiKey) throw new Error(`Missing API key in environment variable ${tinker.apiKeyEnv} (or save one in Settings)`);
  const endpoint = `${tinker.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: tinker.model,
      messages: [
        { role: 'system', content: tinker.systemPrompt },
        { role: 'user', content: text },
      ],
      temperature: tinker.temperature,
      max_tokens: tinker.maxTokens,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`The humanizer answered ${response.status}`);
  const reply = await response.json() as { choices?: Array<{ message?: { content?: unknown } }> } | null;
  const content = reply?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('The humanizer sent no text');
  return content.trim();
}

export function makeHumanizer(
  c: Config['humanizer'],
  timeoutMs = TIMEOUT,
  getTinkerKey?: () => string | null,
): Humanize | null {
  const { command, url, tinker } = c;
  if (command) return (text) => runCommand(command, text, timeoutMs);
  if (url) return (text) => post(url, text, timeoutMs);
  if (tinker) return (text) => callTinker(tinker, text, timeoutMs, getTinkerKey);
  return null;
}
