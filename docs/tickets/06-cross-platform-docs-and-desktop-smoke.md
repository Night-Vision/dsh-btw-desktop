# Ticket 06: Cross-Platform Docs & DSH Desktop `v0.4.x` Smoke Verification

**Spec:** `docs/specs/2026-12-28-btw-v04-parity.md`
**Depends on:** Ticket 01–05

## Scope
1. **Update `README.md`:**
   - Document `/btw`-only scope, 1:1 Claude Code parity features, overlay hotkeys, `f` fork behavior, and subagent-transcript scoping.
   - Remove all Temporary Chat sections and `btw-temp` preset references.
   - Document install/uninstall for DSH Desktop `v0.4.x` on **macOS** (`dsh`), **Windows** (`dsh.cmd`), and **Linux**, plus `npm run check` and `npm test`.
2. **End-to-end smoke verification on DSH Desktop `v0.4.0-rc.1`+:**
   - Install locally via the app's bundled CLI on macOS (and Windows if available).
   - Verify:
     1. `/btw <question>` while main agent is mid-tool-call (does not interrupt main turn, does not enter session log).
     2. Recall of tool output / file read from the current session.
     3. Markdown, fenced code blocks, and dark/light theme tokens.
     4. Bare `/btw` reopen, `Shift+Left/Right` / `[` / `]` / `Tab` stepping, `Up`/`Down` scroll, `Space`/`Enter`/`Esc` dismiss, `c` copy, `x` clear.
     5. `f` fork into background subagent.
     6. `/btw` while viewing a subagent transcript.
     7. Live EN ↔ ZH language switch.

## Test Seam
- `npm run check && npm test` + manual smoke matrix recorded in `README.md` Status table.

## Acceptance Criteria
- `README.md` accurately reflects only shipped, verified behavior and cross-platform install commands.
- All automated checks pass and every verified smoke row is updated in `README.md`.
