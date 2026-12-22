# J.A.R.V.I.S.

It gets the public repos you already wrote seen. Claude pitches campaigns and drafts posts for Reddit, HN and X, and you post them yourself.

The name stands for Just Another Redundant Visibility & Impressions System.

## What you need

- Node.js 22.18 or newer
- git
- Claude Code installed and logged in, with `claude` on your PATH

The app does not need an API key. It uses your own Claude Code login for drafting.

## Start

```sh
npm install
npm start
```

Open http://localhost:4747. If you changed `port`, open that port instead. To stop the app, press Ctrl+C in the terminal.

The app listens on `127.0.0.1` only. On first run it shows Today with a form to add repos.

Settings live in `jarvis.config.json` in the project folder. The file is optional because every key has a default. Copy `jarvis.config.example.json` to start, and restart the app after a change.

## How it works

1. Add repos. Give the app a projects folder. It finds the git repos inside it and you pick the ones to track.
2. Pitch. A button runs Claude in the repo folder with read-only file tools and the app's own MCP tools. Claude sends back up to 12 pitches. Each one names the platforms that suit it and the file, commit or number it is based on.
3. Keep or reject. Reject a pitch with an optional reason, or keep it. A kept campaign gets the next label (C1, C2 and so on) and one post per platform. Keeping it starts drafting.
4. Draft. Claude submits each post over MCP. A fixed check rejects AI clichés, emoji, exclamation marks, hashtags, stock openers and posts that are too long, and sends the draft back with the reasons. A draft that passes goes through the humanizer if one is configured. The agent's version is kept beside the humanized one. For HN, Claude sends facts only, with no title and no body.
5. Post. You edit the post if needed, then one button copies the text and opens the platform's submit page. You click post on the platform.
6. Catch. The browser extension notices when a new post goes live and saves its link. Pasting the link by hand works too.
7. Stats. The app polls the public HN and GitHub APIs for stats and repo stars. For Reddit and X, it says when stats are stale, opens the right page, and the extension reads the numbers as you scroll.
8. Learn. Rejected pitches with reasons, kept pitches, and results against the platform average go into the next pitch.

## Browser extension

The extension in [`extension/`](extension/README.md) catches new posts and keeps Reddit and X numbers current. Read [extension/README.md](extension/README.md) for how to load it, what it reads and what it sends.

## Settings

Create `jarvis.config.json` in the project folder. `jarvis.config.example.json` has every key at its default. Unknown keys are an error.

| Key | Default | What it does |
| --- | --- | --- |
| `port` | `4747` | Local port the app listens on at `127.0.0.1`. If you change it, change it in the extension too. |
| `dataDir` | `"data"` | Folder for the SQLite database and the temporary MCP config Claude uses. Relative paths are relative to the project folder. |
| `claudeModel` | `null` | Model passed to Claude Code with `--model`. `null` uses Claude Code's default model. |
| `cooldownHours` | `{ "hn": 72, "reddit": 168, "x": 12 }` | Hours to wait before posting again on a platform. Reddit counts per subreddit. A post on cooldown leaves Today and shows a wait notice. |
| `staleHours` | `48` | Age in hours after which Reddit or X stats count as stale. Only posts under 30 days old count. |
| `humanizer.command` | `null` | Shell command that rewrites a draft body. It reads the body on stdin and prints the result to stdout. |
| `humanizer.url` | `null` | URL that rewrites a draft body. It gets `POST { "text": "..." }` and must answer `{ "text": "..." }`. |

## Humanizer

The humanizer is optional. Set `humanizer.command` or `humanizer.url` in `jarvis.config.json`. It rewrites the body of a draft, not the title. It is never used for HN. If both are set, `command` wins.

A command gets the text on stdin and must print the result to stdout within 120 seconds. It runs through a shell, so quote paths and arguments for your shell.

```json
{
  "humanizer": { "command": "my-humanizer --plain", "url": null }
}
```

A URL gets `POST` with `{ "text": "..." }` and must answer `{ "text": "..." }` within 120 seconds.

```json
{
  "humanizer": { "command": null, "url": "http://127.0.0.1:8080/humanize" }
}
```

If the humanizer fails, times out or sends no text, the plain draft is used and the post says `Humanizer failed, this is the plain draft`. The agent's draft is always kept beside the result.

## Other agents

Claude is launched by the app through Claude Code. Any agent that speaks MCP over HTTP can use the same tools at:

```text
http://127.0.0.1:4747/mcp
```

Change the port if you changed `port`. Connect an agent with its own MCP command:

```sh
codex mcp add jarvis --url http://127.0.0.1:4747/mcp
gemini mcp add --transport http jarvis http://127.0.0.1:4747/mcp
opencode mcp add jarvis --url http://127.0.0.1:4747/mcp
```

If your version differs, run `<tool> mcp add --help`. You can also add the server in each tool's config file.

In `~/.codex/config.toml`:

```toml
[mcp_servers.jarvis]
url = "http://127.0.0.1:4747/mcp"
```

In `~/.gemini/settings.json`:

```json
{
  "mcpServers": {
    "jarvis": { "httpUrl": "http://127.0.0.1:4747/mcp" }
  }
}
```

In `opencode.jsonc` in your project:

```jsonc
{
  "mcp": {
    "servers": {
      "jarvis": { "type": "remote", "url": "http://127.0.0.1:4747/mcp" }
    }
  }
}
```

Agents show up in the app after they connect. They can read repos, pitch campaigns, get work and submit drafts, under the same rules as Claude.

## What it will not do

- It will not post for you. Nothing is ever posted to a platform by the app, Claude or the extension. The app copies the text and opens a submit page, and you click post. The extension only reads pages you opened.
- It will not write for Hacker News. HN bans generated text, so for HN the app only gives facts and likely replies and you write the words. The server refuses a drafted HN title or body. You can type your own title and first comment in the app.
- It will not ask for an API key. It runs on your Claude Code login, git and the public HN and GitHub APIs.
- It will not send your data anywhere itself. Drafts are made by Claude through your own Claude Code login, so the repo text Claude reads goes to Anthropic like any Claude Code session. The app itself sends nothing anywhere except asking the public HN and GitHub APIs for your stats. The extension sends only to the app on this computer.
- It will not let Claude edit your files or run commands. Claude runs with read-only file tools that only reach inside the repo folder, and without your global instructions, hooks or other MCP servers.
- It will not make videos. If a repo has a `brag-output/` folder with an `.mp4`, the app adds a Launch pitch for it.

## Tests

```sh
npm test
npm run check
```

`npm test` runs the full test suite. It needs no network and never launches a real agent. `npm run check` type-checks the code.
