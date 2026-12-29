# Ticket 05: Fork `/btw` Answer (`f`) into Tool-Enabled Background Subagent

**Spec:** `docs/specs/2026-12-28-btw-v04-parity.md`
**Depends on:** Ticket 02, Ticket 04

## Scope
1. **Host `/api/btw/fork` route (`lib/index.js`):**
   - Accept `{ sessionId, question, answer, selection }`.
   - Fork the parent session at `latest-completed-turn` (or `latest-started` when appropriate) via `ctx.sessionController.forkSession(sessionId, plan)` / `ctx.subagents` (`@deepseek-ai/dsh-subagent-fork-in-process` / `agents.createFromData`).
   - Seed the forked child with the parent's completed turns plus the `/btw` question and answer so it continues with full tool access and reports its result back to the parent session.
   - Surface clear `btw.forkFailed|<detail>` errors if `subagents`/`sessionController` is unavailable or at `ACTIVATION_LIMIT_REACHED`.
2. **Client `f` hotkey (`lib/client.js`):**
   - Bind `f` on a settled `/btw` answer to call `/api/btw/fork`, show brief confirmation or error toast/inline status, and dismiss the overlay on success.

## Test Seam
- **Seam 1 (`test/host.test.mjs`):** Verify `/api/btw/fork` forks at the parent's completed turn, seeds the `/btw` Q&A, launches the background child, and maps `ACTIVATION_LIMIT_REACHED` / missing service to `btw.forkFailed`.
- **Seam 2 (`test/client-state.test.mjs`):** Verify `f` is a no-op while streaming/empty and triggers fork + dismiss on a settled answer.

## Acceptance Criteria
- Pressing `f` on a settled `/btw` answer spawns a forked background subagent with full parent context + the `/btw` exchange and returns focus to the main session.
- Main session history is not polluted by the `/btw` exchange itself; only the subagent's completion notice returns to the parent.
- `npm run check && npm test` pass.
