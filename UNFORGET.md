# UNFORGET

<!-- unforget-format: v2 -->

**Last promoted:** never
**Currently shipping toward:** v1, plain UI with the whole loop working

Source for S1 to S4: `docs/2026-12-21-gemini-brainstorm.md`. Source for the A and U rows: the v1 build and its final review.

## 1. Paused plans

| # | Target | Finding | Urgency | Effort | Status |
|---|---|---|---|---|---|

### Detail - Paused plans

## 2. Session spillover

| # | Target | Finding | Urgency | Effort | Status |
|---|---|---|---|---|---|
| S1 | 🔵 NEXT | Decorated view on top of the plain radial one: switchboard or another style, moving beads, zoom | 🟢 MEDIUM | Large | `@status:open` The plain view works; views are folders in `views/` |
| S2 | 🔴 THIS | Read-only Chrome extension that captures X and Reddit stats, plus stale-stats prompts | 🟢 MEDIUM | Medium | `@status:done-unverified` `@verified:code` Built in `extension/`; needs U1 |
| S3 | 🔵 NEXT | Connect Daniel's own humanizer model to the rewrite step on drafts | 🟢 MEDIUM | Small | `@status:blocked` The app side is built. Needs to know how the model runs |
| S4 | 🟡 LATER | Email with the day's links, copy and media to post | ⚪ LOW | Small | `@status:open` Timing not confirmed by Daniel |

### Detail - Session spillover

- **S1** - Daniel deferred this himself (22:11): fundamentals first with a plain Notion-style UI, then make it look good. On 2026-12-21 he asked for the radial layout itself in v1, drawn as a plain white Notion-style page, so only the decoration is still deferred. Daniel's sketch, which he calls rough: `docs/2026-12-21-radial-sketch.png`.
- **S2** - Daniel's idea (21:49). Gemini's handoff spec moved it to phase 2; Daniel never replied to that spec. Reddit's public `.json` endpoint returned 403 from this machine on 2026-12-21, so the free Reddit polling planned for phase 1 may not work, so Daniel chose the extension for Reddit stats (2026-12-21). That puts it in v1. Built 2026-12-22 and its reader tested on real public X, Reddit and HN pages. Never loaded as an extension in Chrome.
- **S3** - Daniel asked for it twice (21:20, 21:49). Gemini's handoff spec contradicts itself: it lists an optional local voice pass and also cuts local 32B model integration. Daniel says (2026-12-21) he already has a humanizer model that scores 0.00% on Pangram. It was not found in Ollama or by name in the project folders; where it runs is an open question. Since 2026-12-22 `humanizer.command` or `humanizer.url` in `jarvis.config.json` takes any model, tested with a stand-in that needs 75 seconds. Deferred because: user-decision.
- **S4** - Daniel's original delivery idea (21:27), before the dashboard existed. Gemini moved it to v1.5.

## 3. Audit findings

| # | Target | Finding | Urgency | Effort | Status |
|---|---|---|---|---|---|
| A1 | 🟡 LATER | A humanizer command that hangs can outlive the app on macOS and Linux | ⚪ LOW | Small | `@status:open` From the Task 6 review |
| A2 | ⚪ SOMEDAY | The X counter counts Chinese, Japanese and Korean letters as 1, and X counts them as 2 | ⚪ LOW | Small | `@status:open` X shows the real count before posting |
| A3 | ⚪ SOMEDAY | macOS, Linux and screen readers were never tried | ⚪ LOW | Medium | `@status:open` Built for them, only run on Windows |

### Detail - Audit findings

- **A1** - `server/humanize.ts` and `server/kill.ts`. On Windows a grandchild can also survive if the shell exits first. Deferred because: scaffolding (needs a Mac or Linux machine to test).
- **A2** - `countXChars` in `server/slop.ts` and its copy `xLength` in `web/client.js`. Deferred because: scope (posts are in English).
- **A3** - Deferred because: scaffolding.

## 4. User-reported / observed

| # | Target | Finding | Urgency | Effort | Status |
|---|---|---|---|---|---|
| U1 | 🔴 THIS | Load the extension in Chrome and make one real clamshell post with "Copy and open" | 🔴 CRITICAL | Small | `@status:blocked` Only Daniel can post. This is what "done" means for v1 |

### Detail - User-reported / observed

- **U1** - It also covers the parts no test could reach: the pop-up and clipboard in normal Chrome, the extension catching the post and its stats, and Ctrl+C stopping the app. Deferred because: user-decision.
