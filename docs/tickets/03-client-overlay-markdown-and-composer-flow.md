# Ticket 03: Client Overlay `MarkdownText` Rendering & Direct Composer Trigger

**Spec:** `docs/specs/2026-12-28-btw-v04-parity.md`
**Depends on:** Ticket 02

## Scope
1. **Replace composer hack (`lib/client.js`):**
   - Delete `useInput` regex watcher + `setDraft("")` hack and `transcriptOf(chat)` plain-text scraper.
   - Use `ctx.commandUi.decorate('btw', { kind: 'action', run })` for bare `/btw` (no args) to reopen the overlay on the most recent exchange for the active `sessionId` (or open the empty/usage state).
   - Connect direct `/btw <question>` submissions from the host command to open/stream the dock overlay automatically.
   - Apply the `btw` chip decision (drop `BtwTrigger` for strict 1:1 composer-only `/btw`, or keep as mouse trigger if chosen).
2. **Native Markdown rendering:**
   - Add `@deepseek-ai/dsh-client-ui-primitives` to `package.json` `dsh.client.inject` (per verified Ticket 01 export).
   - Render `/btw` answers with `MarkdownText` (incremental streaming, syntax-highlighted fenced code blocks, TeX math, clickable file links, `--dsw-*` theme tokens).
   - Keep streaming caret/pending indicator and `Stop` (`askCancel`) button.

## Test Seam
- **Seam 1 (`test/host.test.mjs`)** + `npm run check`: verify host-to-client command payload contract and syntax check on `lib/client.js`.

## Acceptance Criteria
- Typing `/btw <question>` + Enter in the main composer streams a Markdown-rendered answer in the dock overlay without modifying the main draft or transcript.
- Code blocks, lists, inline code, and TeX math render using DSH's native `MarkdownText` with both light and dark themes.
- Zero custom Markdown parsing code added.
