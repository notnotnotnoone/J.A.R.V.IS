// Stands in for the claude command. It appends what it was given to FAKE_CLAUDE_RECORD,
// one JSON line per run, then does what FAKE_CLAUDE_MODE says for that run.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

const record = process.env.FAKE_CLAUDE_RECORD;
const modes = process.env.FAKE_CLAUDE_MODE.split(',');
const run = existsSync(record) ? readFileSync(record, 'utf8').split('\n').length - 1 : 0;
const mode = modes[Math.min(run, modes.length - 1)];

let stdin = '';
for await (const chunk of process.stdin.setEncoding('utf8')) stdin += chunk;

// Nothing here outlives a broken test for long.
setTimeout(() => process.exit(9), 60_000).unref();

let childPid = null;
if (mode === 'hang') {
  childPid = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' }).pid;
}

appendFileSync(record, `${JSON.stringify({
  args: process.argv.slice(2),
  cwd: process.cwd(),
  stdin,
  toolTimeout: process.env.MCP_TOOL_TIMEOUT,
  git: ['KEY', 'VALUE'].map((part) => process.env[`GIT_CONFIG_${part}_${process.env.GIT_CONFIG_COUNT - 1}`]),
  pid: process.pid,
  childPid,
})}\n`);

const result = (isError, text) => JSON.stringify({ type: 'result', is_error: isError, result: text });

if (mode === 'succeed') {
  console.log(result(false, 'All done'));
} else if (mode === 'wait') {
  // Finishes once the test has done what Claude would have done through the app.
  const timer = setInterval(() => {
    if (!existsSync(`${record}.go${run}`)) return;
    clearInterval(timer);
    console.log(result(false, 'All done'));
  }, 20);
} else if (mode === 'error') {
  // Exit code 0 and a line on stderr, so only is_error says that it failed.
  process.stderr.write('A warning\n');
  console.log(result(true, `Credit balance is too low ${'x'.repeat(400)}`));
} else if (mode === 'leftover') {
  // Exits at once, but a process it started keeps the output open.
  spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20_000)'], {
    cwd: tmpdir(), stdio: ['ignore', 'inherit', 'inherit'], detached: true,
  }).unref();
  console.log(result(true, 'Finished on time'));
} else if (mode === 'crash') {
  process.stderr.write('Something broke\nThe real reason\n\n');
  process.exitCode = 1;
} else if (mode === 'quiet-crash') {
  console.log(result(false, 'It gave up'));
  process.exitCode = 3;
} else if (mode === 'silent-crash') {
  process.exitCode = 3;
} else if (mode === 'stream') {
  console.log(JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-sonnet-test' }));
  console.log(JSON.stringify({
    type: 'assistant',
    message: {
      content: [
        { type: 'tool_use', name: 'Read', input: { file_path: '/repo/README.md' } },
        { type: 'tool_use', name: 'mcp__jarvis__get_repo', input: { repo: 'clamshell' } },
        { type: 'text', text: 'Checking repo history before pitching.' },
        { type: 'tool_use', name: 'mcp__jarvis__pitch_campaigns', input: { pitches: [{}, {}] } },
      ],
    },
  }));
  console.log(result(false, 'All done'));
} else if (mode === 'garbage') {
  console.log('not JSON');
} else if (mode === 'hang') {
  setInterval(() => {}, 1000);
}
