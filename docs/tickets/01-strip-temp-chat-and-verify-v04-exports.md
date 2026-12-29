# Ticket 01: Strip Temporary Chat, Apply Ponytail Cleanups & Verify `v0.4.0-rc.1` Exports

**Spec:** `docs/specs/2026-12-28-btw-v04-parity.md`
**Depends on:** None

## Scope
1. **Remove Temporary Chat completely:**
   - `cordis.yml`: delete `btw-temp-preset` block; keep only the `dsh-btw` loader row.
   - `lib/index.js`: delete `open`/`send`/`poll`/`close` RPC routes, `temps` map, `burnTemp`/`burnAllTemps`, `installModelSelection`, `sessionEvents`/`finalAssistantOutput`/`collectChunkDelta`, and all POSIX session/PID-marker helpers (`encodeSegmentChar`, `projectKey`, `sessionDir`, `burnSession`, `pidAlive`, `readMarker`, `writeMarker`, `sweepMarker`, `DSH_HOME`, `MARKER_PATH`).
   - `lib/client.js`: delete `temp` store/actions, `BtwTempEntry`, `BtwTempTitle`, `BtwTempBody`, `sidebarRight`/`sidebarRightTabs` injection, `GHOST_ICON`, temp-chat CSS, and temp-chat EN/ZH strings.
   - `package.json`: remove `@deepseek-ai/dsh-client-ui-sidebar-right` from `dsh.client.inject`; add `"test": "node --test"`.
2. **Apply `ponytail-audit` cleanups in `lib/client.js`:**
   - Register `ctx.slots.inject(...)` directly inside `ctx.effect(...)` (remove manual `fibers` array + disposal loop).
   - Consolidate duplicate `NAME`/`NS` constants.
   - Replace `composing` ref + `setTimeout(..., 10)` boilerplate with `e.nativeEvent.isComposing`.
3. **Verify `v0.4.0-rc.1` runtime exports** on the installed DSH Desktop build (record findings in a short note at the top of Ticket 02 if any signature differs):
   - Host: `ctx.commands.register`, `ctx.sessionData.open`, `Session` message derivation, `ctx.sessionController.forkSession`, `ctx.subagents`, `Fiber.signal`.
   - Client: `ctx.commandUi.decorate`, `@deepseek-ai/dsh-client-ui-primitives` (`MarkdownText`).

## Test Seam
- **Seam 1 (`test/host.test.mjs`):** Create baseline test harness mounting `lib/index.js` `apply(ctx)` against fake Cordis services; assert only `/api/btw/{ask,askPoll,askCancel}` routes are registered and `npm run check && npm test` pass.

## Acceptance Criteria
- Zero Temporary Chat code, preset rows, or filesystem/PID-marker calls remain in the repo.
- Existing `/btw` ask/poll/cancel flow still passes `npm run check` and `npm test`.
- Verified `v0.4.0-rc.1` service/module signatures are confirmed for Tickets 02–05.
