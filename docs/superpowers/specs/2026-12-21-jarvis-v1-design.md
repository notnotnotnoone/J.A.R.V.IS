# J.A.R.V.I.S. v1 design

Just Another Redundant Visibility & Impressions System.

Sources: the brainstorm in `docs/2026-12-21-gemini-brainstorm.md`, the sketch in `docs/2026-12-21-radial-sketch.png`, and the approved look in `docs/mockups/radial-plain.html`. Items marked **(call)** were decided by the agent, not by Daniel, and are open to correction.

## Why

Daniel has about 15 public repos and almost nobody has seen them. J.A.R.V.I.S. is a local app where the coding agents he already pays for do the marketing work, and he does the clicking. It is built for him and works for anyone who clones it. When the two conflict, his taste wins.

**Done means:** clamshell has a real post live, and its stats show up in the app.

## Goals

- Point it at a projects folder and pick repos.
- An agent reads a repo and pitches about 12 text-only campaigns. Daniel keeps or rejects each one.
- An agent drafts posts for kept campaigns only.
- Daniel posts by hand. The app fills in the submit page and the clipboard.
- Stats come back in, and rejections and results shape the next pitches.
- The look is one replaceable layer.

## Non-goals for v1

- Posting automatically, or using paid platform APIs.
- Making videos. `/brag` does that. The app only picks up its output.
- Decorated skins (switchboard, Paint), moving beads, semantic zoom.
- The daily email.
- Launching agents other than Claude from a button. Others connect over MCP.
- Running or hosting the humanizer model.

## Anti-goals

- It feels like another glowing Jarvis clone.
- It takes longer to use than posting by hand.
- It needs an API key, an account or a build step.
- A post goes out that Daniel did not click.

## Constraints

- Everything runs on `127.0.0.1`. No cloud, no login.
- Agents run on the user's own subscriptions, through their CLIs.
- Hacker News bans generated and AI-edited text in posts. For HN the app gives facts and likely replies, and the user writes the words. The server refuses a drafted HN title or body.
- Reddit's public `.json` endpoint returned 403 when tested on 2026-12-21, so Reddit and X stats come from a browser extension. HN and GitHub have free APIs that work.
- UI copy is short, blunt and slightly impatient. No jokes, no exclamation marks, no robot roleplay.

## Approaches

1. **One small local Node app, no build step. Picked (call).** A single process serves the page, the API and the MCP endpoint, and stores everything in SQLite. Node 22.18+ runs TypeScript and has SQLite built in, so there are few dependencies. A view is a folder of plain JavaScript, so swapping it needs no rebuild. Trade-off: no component library to lean on.
2. **React and Vite in front of a separate server.** More ready-made parts, but it adds a build step and ties every future view to React, which works against "swappable for anything, at any time".
3. **A desktop app (Tauri or Electron).** Feels more like a product, but installing it is harder, updates need packaging, and the browser extension would still need a local server.

## How it works

```text
browser view ──HTTP + live updates──┐
Claude (launched by the app) ──MCP──┤  local server ── SQLite
Codex, Gemini, OpenCode ──MCP───────┤      │
Chrome extension ──HTTP─────────────┘      └── reads repos, HN API, GitHub API
```

### The loop

1. **Add repos.** The user gives a folder. The app lists git repos inside it and the user picks some.
2. **Pitch.** A button runs Claude in the repo folder with read-only file tools and the app's own MCP tools. It submits up to 12 pitches. Each names the platforms that suit it and the real file, commit or number it is based on.
3. **Keep or reject.** A rejection can carry a reason. A kept campaign gets the next label (C1, C2) and one post per platform. Keeping starts drafting.
4. **Draft.** The agent submits each post. A fixed check rejects AI clichés and sends the draft back with the reasons. A draft that passes goes through the humanizer if one is set up. The agent's version is always kept beside the humanized one, in case a fact changed.
5. **Post.** The user edits, then clicks one button that copies the text and opens the platform's submit page.
6. **Catch.** The extension notices the new post and saves its link. Pasting the link by hand always works too.
7. **Stats.** HN and GitHub are polled. For Reddit and X, the app says when stats are stale, opens the right page, and the extension reads the numbers as the user scrolls.
8. **Learn.** Rejected pitches with reasons, kept pitches, and results against the platform average go into the next pitch.

### Post status

- **drafting:** hollow dot. The agent or the humanizer is not finished.
- **ready:** amber dot. Waiting on the user.
- **posted:** green dot. The link is saved.

### Screens

The graph is the approved mockup: platforms on top, campaigns below them, the selected repo, the agent in the middle, other repos at the sides. Only the selected repo shows campaigns and wires. A panel shows Today until something is clicked. It sits to the right on wide windows and below on narrow ones.

With many repos, up to eight sit beside the agent. The rest are behind an "All repos" pill. **(call)**

### Launch videos

If a repo has a `brag-output/` folder with a video, the app adds one "Launch" pitch marked as having a video. Other campaigns are text only. A repo without a video still works.

### Views

The server owns all data and rules. A view gets a snapshot of the state plus a list of actions, and draws it. Colors, type and spacing live in one CSS file. A new view is a new folder in `views/`. The switcher appears only when there is more than one.

### Humanizer

Optional, set in the config file as either a command that reads text on stdin and writes text on stdout, or a local URL. It is never applied to HN. If it fails, the plain draft is used and the post says so. It can only be set in the file, not from the page, because it runs a command. **(call)**

### Safety

- The server only listens on `127.0.0.1` and rejects requests whose Host is not local or whose Origin is another website.
- Claude is launched without the user's global instructions, hooks or other MCP servers, with file reading only. It cannot run commands or edit files.
- Nothing is ever submitted to a platform by the app or the extension. The extension only reads pages the user opened, and only sends items that match a post the app is tracking.

### Defaults (call)

- Port 4747.
- Cooldowns, shown as a warning and not a block: HN 72 hours, the same subreddit 7 days, X 12 hours.
- Stats are stale after 48 hours, for posts less than 30 days old.
- One Claude job at a time.

## Left to the builder

File layout inside the plan's structure, SQL details, and visual details the mockup does not show, as long as they match its spacing, colors and tone.
