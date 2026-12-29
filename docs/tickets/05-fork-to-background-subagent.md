# Ticket 05: Fork `/btw` Answer (`f`) into Tool-Enabled Background Subagent

**Spec:** `docs/specs/2026-12-28-btw-v04-parity.md`
**Depends on:** Ticket 02, Ticket 04

## Scope
1. **Host `/api/btw/fork` route (`lib/index.js`):**
   - Accept `{ sessionId, question, answer, selection }`.
   - Verified in `0.4.0-rc.1`: `dsh-subagent-fork-in-process` registers the `"fork"` provider (`inheritsParentContext: true`, `continuable: true`) on `ctx.subagents`, so a single `ctx.subagents.startActivation({ provider: "fork", label, parent: ctx.get("agents").get(sessionId), prompt, agentOptions, delivery: "parent" })` natively forks the parent's completed turns, seeds the `/btw` Q&A, runs with full tool access, and delivers results back to the parent session.
   - Surface clear `btw.forkFailed|<detail>` errors if `subagents`/`agents`/parent/`fork` provider is unavailable or `startActivation` throws (e.g., `ACTIVATION_LIMIT_REACHED`).
2. **Client `Fork` button & `f` hotkey (`lib/client.js`):**
   - Wire both the `Fork` button and `f` hotkey on a settled `/btw` answer to call `/api/btw/fork`, show `Forking…` while pending, dismiss on success, and surface inline localized `btw.forkFailed` errors on failure.
   - Also resolve `MarkdownText` from `@deepseek-ai/dsh-client-ui-primitives` (the exact `window.__ModuleLoader__` ID in `0.4.0-rc.1`) first before `/client` fallback.

## Test Seam
- **Seam 1 (`test/host.test.mjs`):** Verify `/api/btw/fork` forks at the parent's completed turn, seeds the `/btw` Q&A, launches the background child, and maps `ACTIVATION_LIMIT_REACHED` / missing service to `btw.forkFailed`.
- **Seam 2 (`test/client-state.test.mjs`):** Verify `f` is a no-op while streaming/empty and triggers fork + dismiss on a settled answer.

## Acceptance Criteria
- Pressing `f` on a settled `/btw` answer spawns a forked background subagent with full parent context + the `/btw` exchange and returns focus to the main session.
- Main session history is not polluted by the `/btw` exchange itself; only the subagent's completion notice returns to the parent.
- `npm run check && npm test` pass.
