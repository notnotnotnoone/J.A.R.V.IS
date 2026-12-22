import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  INKLING_TWEET_V5_MODEL,
  INKLING_TWEET_V5_SYSTEM_PROMPT,
  makeHumanizer,
} from '../server/humanize.ts';
import { listen } from './listen.ts';

// A command line for a Node script, in a folder with spaces and non-ASCII characters.
function script(t: TestContext, source: string): { command: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis humanize é '));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const file = join(dir, 'humanizer.mjs');
  writeFileSync(file, source);
  return { command: `"${process.execPath}" "${file}"`, dir };
}

const SHOUT = `
let text = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { text += chunk; });
process.stdin.on('end', () => process.stdout.write('\\n  ' + text.toUpperCase() + '  \\n'));
`;

async function serve(t: TestContext, handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  await listen(server);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/rewrite`;
}

test('returns null when neither is set', () => {
  assert.equal(makeHumanizer({ command: null, url: null, tinker: null }), null);
});

test('a command gets the text on stdin and its trimmed output is returned', async (t) => {
  const { command } = script(t, SHOUT);
  const humanize = makeHumanizer({ command, url: null, tinker: null })!;
  assert.equal(await humanize('a "quoted" é $HOME %PATH%\nline'), 'A "QUOTED" É $HOME %PATH%\nLINE');
});

test('long text goes through whole', async (t) => {
  const { command } = script(t, SHOUT);
  const humanize = makeHumanizer({ command, url: null, tinker: null })!;
  assert.equal((await humanize('é'.repeat(500_000))).length, 500_000);
});

test('a command that fails rejects, even without reading its input', async (t) => {
  const { command } = script(t, 'process.exit(3);');
  const humanize = makeHumanizer({ command, url: null, tinker: null })!;
  await assert.rejects(humanize('x'.repeat(5_000_000)), /exit code 3/);
});

test('a command that takes too long is killed along with its children', async (t) => {
  const { command, dir } = script(t, `
import { writeFileSync } from 'node:fs';
writeFileSync(new URL('pid', import.meta.url), String(process.pid));
setInterval(() => {}, 1000);
`);
  const humanize = makeHumanizer({ command, url: null, tinker: null }, 3000)!;
  await assert.rejects(humanize('text'), /took too long/);
  const pid = Number(readFileSync(join(dir, 'pid'), 'utf8'));
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  for (let tries = 0; alive() && tries < 50; tries++) await new Promise((done) => setTimeout(done, 100));
  assert.equal(alive(), false);
});

test('a URL gets the text as JSON and returns the text of the reply', async (t) => {
  const seen: unknown[] = [];
  const url = await serve(t, (req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      seen.push([req.method, req.headers['content-type'], JSON.parse(body)]);
      res.end(JSON.stringify({ text: 'Rewritten' }));
    });
  });
  assert.equal(await makeHumanizer({ command: null, url, tinker: null })!('Draft é'), 'Rewritten');
  assert.deepEqual(seen, [['POST', 'application/json', { text: 'Draft é' }]]);
});

test('a URL that answers with an error or without text rejects', async (t) => {
  const failing = await serve(t, (_, res) => res.writeHead(500).end(JSON.stringify({ text: 'x' })));
  await assert.rejects(makeHumanizer({ command: null, url: failing, tinker: null })!('a'), /500/);
  const empty = await serve(t, (_, res) => res.end('{}'));
  await assert.rejects(makeHumanizer({ command: null, url: empty, tinker: null })!('a'), /no text/);
});

test('a URL that takes too long rejects', async (t) => {
  const url = await serve(t, () => {});
  await assert.rejects(makeHumanizer({ command: null, url, tinker: null }, 100)!('a'), { name: 'TimeoutError' });
});

test('if both are set, the command wins', async (t) => {
  const { command } = script(t, SHOUT);
  const url = await serve(t, (_, res) => res.end(JSON.stringify({ text: 'from the URL' })));
  assert.equal(await makeHumanizer({ command, url, tinker: null })!('a'), 'A');
});

test('tinker posts an OpenAI chat completion request with bearer auth and returns trimmed text', async (t) => {
  const envKey = 'JARVIS_TEST_TINKER_KEY';
  const prev = process.env[envKey];
  process.env[envKey] = 'tk-test-secret';
  t.after(() => {
    if (prev === undefined) delete process.env[envKey];
    else process.env[envKey] = prev;
  });

  const seen: Array<{ method?: string; url?: string; auth?: string; body: unknown }> = [];
  const serverUrl = await serve(t, (req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      seen.push({
        method: req.method,
        url: req.url,
        auth: req.headers.authorization,
        body: JSON.parse(body),
      });
      res.end(JSON.stringify({ choices: [{ message: { content: '  natural tweet  ' } }] }));
    });
  });
  const baseUrl = serverUrl.replace(/\/rewrite$/, '/');
  const humanize = makeHumanizer({
    command: null,
    url: null,
    tinker: {
      model: INKLING_TWEET_V5_MODEL,
      baseUrl,
      apiKeyEnv: envKey,
      systemPrompt: INKLING_TWEET_V5_SYSTEM_PROMPT,
      temperature: 0.7,
      maxTokens: 512,
    },
  })!;
  assert.equal(await humanize('rough draft'), 'natural tweet');
  assert.deepEqual(seen, [{
    method: 'POST',
    url: '/chat/completions',
    auth: 'Bearer tk-test-secret',
    body: {
      model: INKLING_TWEET_V5_MODEL,
      messages: [
        { role: 'system', content: INKLING_TWEET_V5_SYSTEM_PROMPT },
        { role: 'user', content: 'rough draft' },
      ],
      temperature: 0.7,
      max_tokens: 512,
    },
  }]);
});

test('tinker rejects when the API key env var is missing', async () => {
  const envKey = 'JARVIS_TEST_MISSING_TINKER_KEY';
  delete process.env[envKey];
  const humanize = makeHumanizer({
    command: null,
    url: null,
    tinker: {
      model: INKLING_TWEET_V5_MODEL,
      baseUrl: 'http://127.0.0.1:1',
      apiKeyEnv: envKey,
      systemPrompt: INKLING_TWEET_V5_SYSTEM_PROMPT,
      temperature: 0.7,
      maxTokens: 512,
    },
  })!;
  await assert.rejects(humanize('draft'), /JARVIS_TEST_MISSING_TINKER_KEY/);
});

test('tinker falls back to the saved key callback when env var is missing', async (t) => {
  const envKey = 'JARVIS_TEST_FALLBACK_TINKER_KEY';
  delete process.env[envKey];
  let authHeader: string | undefined;
  const serverUrl = await serve(t, (req, res) => {
    authHeader = req.headers.authorization;
    res.end(JSON.stringify({ choices: [{ message: { content: 'from saved key' } }] }));
  });
  const baseUrl = serverUrl.replace(/\/rewrite$/, '');
  const humanize = makeHumanizer({
    command: null,
    url: null,
    tinker: {
      model: INKLING_TWEET_V5_MODEL,
      baseUrl,
      apiKeyEnv: envKey,
      systemPrompt: INKLING_TWEET_V5_SYSTEM_PROMPT,
      temperature: 0.7,
      maxTokens: 512,
    },
  }, undefined, () => 'tk-saved-key')!;
  assert.equal(await humanize('draft'), 'from saved key');
  assert.equal(authHeader, 'Bearer tk-saved-key');
});

test('tinker rejects on HTTP error or empty choices', async (t) => {
  const envKey = 'JARVIS_TEST_TINKER_KEY_ERR';
  process.env[envKey] = 'tk-test';
  t.after(() => { delete process.env[envKey]; });
  const failing = (await serve(t, (_, res) => res.writeHead(401).end('{}'))).replace(/\/rewrite$/, '');
  const empty = (await serve(t, (_, res) => res.end(JSON.stringify({ choices: [] })))).replace(/\/rewrite$/, '');
  const base = {
    model: INKLING_TWEET_V5_MODEL,
    apiKeyEnv: envKey,
    systemPrompt: INKLING_TWEET_V5_SYSTEM_PROMPT,
    temperature: 0.7,
    maxTokens: 512,
  };
  await assert.rejects(makeHumanizer({ command: null, url: null, tinker: { ...base, baseUrl: failing } })!('a'), /401/);
  await assert.rejects(makeHumanizer({ command: null, url: null, tinker: { ...base, baseUrl: empty } })!('a'), /no text/);
});
