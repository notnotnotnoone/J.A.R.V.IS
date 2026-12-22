# UNFORGET

<!-- unforget-format: v2 -->

**Last promoted:** never
**Currently shipping toward:** v1, plain UI with the whole loop working

Source for every row: `docs/2026-12-21-gemini-brainstorm.md`

## 1. Paused plans

| # | Target | Finding | Urgency | Effort | Status |
|---|---|---|---|---|---|

### Detail - Paused plans

## 2. Session spillover

| # | Target | Finding | Urgency | Effort | Status |
|---|---|---|---|---|---|
| S1 | 🔵 NEXT | Decorated view on top of the plain radial one: switchboard or another style, moving beads, zoom | 🟢 MEDIUM | Large | `@status:open` Waits until the plain view works end to end |
| S2 | 🔴 THIS | Read-only Chrome extension that captures X and Reddit stats, plus stale-stats prompts | 🟢 MEDIUM | Medium | `@status:open` Moved into v1 |
| S3 | 🟡 LATER | Daniel's own humanizer model as a rewrite step on drafts | 🟢 MEDIUM | Medium | `@status:open` The model exists; may belong in v1, being discussed |
| S4 | 🟡 LATER | Email with the day's links, copy and media to post | ⚪ LOW | Small | `@status:open` Timing not confirmed by Daniel |

### Detail - Session spillover

- **S1** - Daniel deferred this himself (22:11): fundamentals first with a plain Notion-style UI, then make it look good. On 2026-12-21 he asked for the radial layout itself in v1, drawn as a plain white Notion-style page, so only the decoration is still deferred. Daniel's sketch, which he calls rough: `docs/2026-12-21-radial-sketch.png`.
- **S2** - Daniel's idea (21:49). Gemini's handoff spec moved it to phase 2; Daniel never replied to that spec. Reddit's public `.json` endpoint returned 403 from this machine on 2026-12-21, so the free Reddit polling planned for phase 1 may not work, so Daniel chose the extension for Reddit stats (2026-12-21). That puts it in v1.
- **S3** - Daniel asked for it twice (21:20, 21:49). Gemini's handoff spec contradicts itself: it lists an optional local voice pass and also cuts local 32B model integration. Daniel says (2026-12-21) he already has a humanizer model that scores 0.00% on Pangram. It was not found in Ollama or by name in the project folders; where it runs is an open question.
- **S4** - Daniel's original delivery idea (21:27), before the dashboard existed. Gemini moved it to v1.5.

## 3. Audit findings

| # | Target | Finding | Urgency | Effort | Status |
|---|---|---|---|---|---|

### Detail - Audit findings

## 4. User-reported / observed

| # | Target | Finding | Urgency | Effort | Status |
|---|---|---|---|---|---|

### Detail - User-reported / observed
