# Ticket 04: In-Memory `/btw` History, Overlay Hotkeys & Subagent Transcript Scoping

**Spec:** `docs/specs/2026-12-28-btw-v04-parity.md`
**Depends on:** Ticket 03

## Scope
1. **Pure state & keyboard reducer (inside `lib/client.js`, exposed via `_state` for zero-build Seam 2 testing):**
   - Maintain per-`sessionId` in-memory `/btw` exchange history (cap 20 per session/subagent transcript; nothing persisted to disk).
   - Track active index, visible recent list (up to 5 dimmed questions above the current answer), and overlay open/closed state.
   - Implement keyboard transitions when overlay is open:
     - `Space`, `Enter`, `Escape` → dismiss overlay (history preserved) and return focus to main composer.
     - `Up` / `Down` → scroll answer viewport.
     - `Shift+Left` / `Shift+Right`, `[` / `]`, `Tab` / `Shift+Tab` → step through earlier exchanges for the active `sessionId`.
     - `c` → copy raw Markdown of the current answer to clipboard.
     - `x` → clear in-memory `/btw` history for the active `sessionId`.
     - `f` → dispatch fork action (wired in Ticket 05).
2. **Subagent transcript scoping (`lib/client.js`):**
   - Key overlay history and `/api/btw/ask` requests by the currently viewed `sessionId` (main session or open subagent transcript) so each transcript keeps an isolated `/btw` thread.
3. **EN/ZH localization:**
   - Add localized hints, keycap legends, copied/cleared feedback, and empty-reopen messages in both `EN` and `ZH`.

## Test Seam
- **Seam 2 (`test/client-state.test.mjs`):**
  - Ring cap at 20; visible dimmed list capped at 5.
  - Bare `/btw` reopens the latest exchange for the active `sessionId`.
  - All hotkey transitions (`Space`/`Enter`/`Esc`, `Shift+Left/Right`, `[`/`]`, `Tab`/`Shift+Tab`, `c`, `x`, `f`).
  - Isolation between main `sessionId` and subagent `sessionId` threads.

## Acceptance Criteria
- All Seam 2 tests pass under `node --test` without a DOM.
- Switching between a main session and a subagent transcript scopes both the displayed `/btw` history and replayed context to that transcript.
- Live EN ↔ ZH switching updates all overlay copy and keycap hints.
