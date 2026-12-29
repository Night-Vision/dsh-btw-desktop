# Ticket 03: Client Overlay `MarkdownText` Rendering & Direct Composer Trigger

**Spec:** `docs/specs/2026-12-28-btw-v04-parity.md`
**Depends on:** Ticket 02

## Verified `0.4.0-rc.1` Runtime Notes
- `dsh-client-ui-commands` (`commandUi.register`) only handles bare `/cmd` on Enter (`if (!bare) return void 0`) and blocks `claimOf` for client-only contributions.
- `dsh-client-input-trigger` (`inputTriggers.registerSource`) supports multiple `/` sources ordered by `order` and returns `{ claim: { name, token, hint, submit } }` from `onPick`, `matchSpace`, `matchClaim`, and `matchEnter`. Using `inputTriggers.registerSource({ trigger: "/", name: "btw", order: -10 })` keeps `/btw <question>` natively inside the main chat composer while typing, clears the draft cleanly on Enter via `commit-draft`, pops up the overlay card on enter into the answering stage, and never touches the session JSONL log.
- `@deepseek-ai/dsh-client-ui-primitives/client` exports `MarkdownText({ text, streaming, variant: "compact" })`.

## User UX Decisions Applied
- Keep `/btw <question>` in the main chat composer while typing; pop up the dock overlay above the composer as soon as it enters the answering stage.
- Keep the `btw` chip beside Send (`conversation.input.right`) as a mouse fallback to reopen/open the overlay.
- Include a **Fork** action button in the overlay header (disabled with tooltip until Ticket 05 wires the `/api/btw/fork` background-subagent RPC).

## Scope
1. **Native composer trigger (`lib/client.js`):**
   - Deleted `useInput` regex watcher + `setDraft("")` hack and `transcriptOf(chat)` plain-text scraper.
   - Registered `/btw` on `ctx.inputTriggers` (`trigger: "/"`, `name: "btw"`, `order: -10`) supporting `/` menu autocomplete, `/btw ` inline pill claim, bare `/btw` reopen, and direct `/btw <question>` submit.
   - Kept `BtwTrigger` (`btw` chip) in `conversation.input.right`.
2. **Native Markdown rendering & Fork button (`lib/client.js`, `package.json`):**
   - Added `@deepseek-ai/dsh-client-input-trigger` and `@deepseek-ai/dsh-client-ui-primitives` to `package.json` `dsh.client.inject`.
   - Rendered `/btw` answers with `MarkdownText` (`variant: "compact"`, `streaming: s.phase === "asking"`), displaying the asked question above the answer, streaming caret, `Stop` (`askCancel`), and the `Fork` button in the header.

## Test Seam
- **Seam 1 (`test/host.test.mjs`)** + `npm run check`: verify syntax on `lib/index.js` & `lib/client.js` plus client module registration and slash-source behavior.

## Acceptance Criteria
- Typing `/btw <question>` + Enter in the main composer stays in chat while typing, clears the composer cleanly on submit, and pops up the dock overlay with a streaming `MarkdownText` answer without touching the session log.
- Code blocks, lists, inline code, links, and TeX math render using DSH's native `MarkdownText` in light and dark themes.
- `Fork` button is visible in the overlay header and ready for Ticket 05 wiring.
- Zero custom Markdown parsing code added.
