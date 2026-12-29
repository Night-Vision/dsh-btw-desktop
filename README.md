# dsh-btw

Ephemeral `/btw` side questions for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) Desktop `v0.4.x`. Ask quick side questions while the main agent keeps running—with full conversation and tool-output context, warm KV prompt cache, rendered Markdown, multi-turn follow-ups, and one-click conversation forking—without polluting the main session history.

Fork of [iluluyu/dsh-btw](https://github.com/iluluyu/dsh-btw) (MIT), rebuilt for DSH Desktop `v0.4.x` with 1:1 Claude Code `/btw` behavior. See [Credits](#credits).

## Features

- **Native `/btw` composer flow**: Type `/btw <question>` directly in the main chat composer (or click the `btw` chip beside Send). On Enter, the transient overlay card opens above the composer while the main task continues uninterrupted.
- **Full live context & KV cache reuse**: Reads the active session's live derived messages (including tool calls and tool outputs), request header, and `toolHistory` directly on the host, trimming any dangling mid-turn tool calls so `/btw` works safely while tools are running and reuses the prompt cache.
- **Rendered Markdown**: Uses DSH's native `MarkdownText` component (tables, fenced code blocks, inline code, and automatic dark/light theme tokens).
- **Multi-turn follow-ups & per-session history**: Click **Follow up** (or press `r`) to ask follow-up side questions in the same overlay. Keeps up to 20 Q&A exchanges per session in memory, shows up to 5 dimmed prior questions above the active answer, and restores the latest answer on bare `/btw` or clicking the `btw` chip.
- **Fork into a real conversation**: Click **Fork** (or press `f`) to fork the current session into a new top-level conversation, seed the `/btw` Q&A thread up to the active entry as real turns below inherited history, and switch to it while leaving the original `/btw` card intact on the parent session.
- **Subagent transcript scoping**: Running `/btw` while viewing a subagent transcript scopes context, history, and the overlay card to that subagent's `sessionId`.
- **Follows DSH language**: English and Chinese, switching live with Settings → General → Language (other locales fall back to English).

### Overlay keyboard shortcuts

| Key | Action |
|---|---|
| `Space` / `Enter` / `Esc` | Dismiss overlay (returns focus to composer) |
| `↑` / `↓` | Scroll answer |
| `Shift+←` / `Shift+→` · `[` / `]` · `Tab` / `Shift+Tab` | Step through `/btw` history |
| `r` | Open inline follow-up input |
| `c` | Copy active answer |
| `x` | Clear `/btw` history for current session |
| `f` | Fork current conversation with `/btw` history |

## Install

1. Launch DSH Desktop once so its `desktop` profile exists, then quit it completely.
2. Install using the CLI bundled inside DSH Desktop (so the plugin installs against the same core the app runs):

**macOS:**
```sh
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile desktop add github:Night-Vision/dsh-btw-desktop
```

**Windows (PowerShell):**
```powershell
& "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add github:Night-Vision/dsh-btw-desktop
```

**Linux:**
```sh
"/path/to/deepseek-harness/resources/runtime/cli/bin/dsh" plugin --profile desktop add github:Night-Vision/dsh-btw-desktop
```

3. Reopen DSH Desktop.

To install from a local clone, pass the local path instead of `github:...` (e.g. `add /path/to/dsh-btw-desktop` or `add .`). To update an existing install, quit Desktop, run `remove`, then `add` again:

```sh
dsh plugin --profile desktop remove dsh-btw
```

## Status

| Feature | DSH Desktop (macOS, manual) | Automated (`node --test`) | Notes |
|---|---|---|---|
| `/btw <question>` composer flow & overlay | Verified on `0.4.0-rc.1` & `0.4.0-rc.2` | Covered | Stays in composer while typing; overlay opens on submit |
| Full session context, tool outputs & KV cache | Verified on `0.4.0-rc.1` & `0.4.0-rc.2` | Covered | Trims dangling mid-turn tool calls; `98%` cache hit observed |
| Native `MarkdownText` (tables, code, theme) | Verified on `0.4.0-rc.1` & `0.4.0-rc.2` | Covered | Renders tables and code cleanly in dark theme |
| Multi-turn `Follow up` (`r`) & history ring | Verified on `0.4.0-rc.1` & `0.4.0-rc.2` | Covered | Replays up to 20 turns per session; shows up to 5 dimmed prior questions |
| Native conversation `Fork` (`f`) | Verified on `0.4.0-rc.2` | Covered | Creates top-level fork, seeds full `/btw` Q&A thread up to active entry, keeps parent card open |
| Overlay keyboard shortcuts & EN/ZH parity | | Covered | Pure reducer & dictionary parity verified in `test/client.test.mjs` |
| Subagent transcript scoping | | Covered | Per-`sessionId` isolation verified in host & client tests |
| Windows & Linux | | Covered (pure JS, zero OS-specific code) | No POSIX shell or filesystem calls; not yet hand-tested on Windows/Linux |

## Requirements

- **DSH Desktop `0.4.0-rc.1` or `0.4.0-rc.2`** (tested on `0.4.0-rc.1` and `0.4.0-rc.2`).
- **A configured model**: `/btw` uses the model selected in the current chat, falling back to the default model in DSH settings.

## Development

Zero runtime dependencies and zero build step—`lib/index.js` (host) and `lib/client.js` (browser, `window.__ModuleLoader__` format) ship directly.

```sh
npm run check   # node --check lib/index.js && node --check lib/client.js
npm test        # node --test (host + client + pure reducer tests)
```

- `lib/index.js`: Host plugin registering `/api/btw/{ask,askPoll,askCancel,seedFork}` over Cordis `connection`, reusing live session context via `ctx.sessions.get(sessionId)`.
- `lib/client.js`: Browser plugin registering the `/btw` `inputTriggers` slash source, `conversation.input.dock` overlay card, `conversation.input.right` chip, and inline history/keyboard state.
- `cordis.yml`: Single-row plugin registration for DSH Desktop/Web.

## Credits

- [iluluyu/dsh-btw](https://github.com/iluluyu/dsh-btw): Original DSH Web plugin this repository is forked from (MIT).

## License

MIT
