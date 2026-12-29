# Ticket 02: Host Full Session Context, KV Cache Prefix Reuse & Unload Lifecycle

**Spec:** `docs/specs/2026-12-28-btw-v04-parity.md`
**Depends on:** Ticket 01

## Verified `0.4.0-rc.1` Runtime Notes (from `app.asar` + Desktop smoke)
- **OpenCode Go verification (`4b93ade`):** Forwarding `sessionId` into `llm.stream(opts)` fixed `400 MissingSessionID` (`x-opencode-session`) and improved response latency on `opencode-go/*`.
- **Full context + KV cache:** `ctx.sessions.get(sessionId)` returns the live `Session` (main or subagent). `session.deriveMessages()`, `session.requestHeader()`, and `session.toolHistory()` yield the exact message prefix, config, and tool definitions `dsh-agent-loop` sends to `llm.stream()`.
- **Why `/btw` stays off `ctx.commands.execute`:** `dsh-commands` unconditionally appends `command/run` and `command/done` to `agent.session` even with `recordInput: false`. Submitting via `/api/btw/ask` keeps **zero** events in the session log and avoids mid-turn append contention.
- **Mid-turn safety:** If `deriveMessages()` ends on an assistant tool-call turn whose tool results are not all committed yet, trim back before that assistant message so providers never reject orphan tool calls.
- **Unload lifecycle:** `ctx.fiber?.signal` (Cordis `0.4.x`) aborts in-flight jobs alongside `ctx.effect`.

## Scope
1. **Host slash command (`lib/index.js`):**
   - Register `/btw` via `ctx.commands.register({ name: 'btw', input: { hint: '<question>' }, recordInput: false, handler })` so `/btw <question>` submits directly from the main composer without writing to the session event log.
2. **Full session context & subagent transcript support:**
   - Replace client-supplied plain-text `transcript` scraping with host-side `ctx.sessionData.open(sessionId, { mode: 'read' })` (`ReadonlySessionData`).
   - Derive full model-visible message history (user messages, assistant replies, tool calls, tool outputs, file reads) up to the last settled state (excluding any in-flight streaming turn).
   - Support both main session IDs and subagent transcript `sessionId`s identically.
3. **Prompt cache alignment + prior `/btw` replay:**
   - Reuse the parent session's system prompt and message prefix so provider prompt caches stay warm; append a minimal side-question instruction + up to 20 prior in-memory `/btw` exchanges for that `sessionId` + the new question.
   - Keep `pickSelection` (active session model → `agentDefaultModel.currentSelection()`) and `[provider/model]` error tagging.
4. **Cordis `v0.4.x` unload cleanup:**
   - Wire `Fiber.signal` / `Fiber.task()` to abort in-flight `llm.stream()` jobs cleanly on plugin unload.

## Test Seam
- **Seam 1 (`test/host.test.mjs`):**
  - `/btw <question>` dispatches with `recordInput: false` and never mutates the session log.
  - Tool calls, tool outputs, and file reads from `sessionData` appear in the `llm.stream()` messages array in original prefix order.
  - Subagent `sessionId` reads from that subagent's log rather than the parent's.
  - Prior `/btw` exchanges (capped at 20) are appended after parent history.
  - Streaming deltas (`askPoll`), cancel (`askCancel`), timeout (`btw.askTimeout`), missing model (`btw.noDefaultModel`), error `[provider/model]`, and `Fiber.signal` abort all pass.

## Acceptance Criteria
- `/btw` answers questions about tool outputs and read files without touching the main session log.
- `llm.stream()` receives the parent's message prefix intact (no synthetic `<conversation>` wrapper).
- `npm run check && npm test` pass with zero external dependencies.
