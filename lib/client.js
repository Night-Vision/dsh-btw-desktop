/**
 * dsh-btw — browser half (zero-build: hand-maintained source AND shipped
 * artifact, in the window.__ModuleLoader__ handoff format).
 *
 * Side question surface:
 * - Type `/btw <question>` directly in the main chat composer (claimed natively
 *   via `inputTriggers` so it stays in chat while typing and never writes to
 *   the session log).
 * - On Enter (answering stage), the transient overlay card pops up above the
 *   composer (`conversation.input.dock`) with native `MarkdownText` rendering,
 *   per-session in-memory history (cap 20, up to 5 dimmed prior questions),
 *   keyboard navigation, and a Fork button (forks into a new conversation).
 * - Bare `/btw` or the `btw` chip reopens the latest exchange for the active
 *   session (main or subagent transcript).
 *
 * All styling resolves against the host page's --dsw tokens with sensible
 * fallbacks; dark theme needs no special handling (the tokens flip).
 *
 * RPC envelope: { ok, value | error } over the `/api` channel, prefix `btw/`.
 */
window.__ModuleLoader__.load({
	id: "dsh-btw",
	factory: (require) => {
		const React = require("react");
		const { useEffect, useLayoutEffect, useRef, useState, useReducer } = React;
		const h = React.createElement;

		let MarkdownText = null;
		try {
			const prim = require("@deepseek-ai/dsh-client-ui-primitives");
			const mt = prim?.MarkdownText;
			if (typeof mt === "function" || (mt !== null && typeof mt === "object" && "$$typeof" in mt)) {
				MarkdownText = mt;
			}
		} catch { /* host without ui-primitives */ }

		const RPC_PREFIX = "btw/";
		const POLL_MS = 250;
		const NS = "dsh-btw";
		const MAX_HISTORY = 20;
		const MAX_DIMMED = 5;
		const SCROLL_PX = 80;

		const EN = {
			cmdLabel: "Side question",
			cmdDescription: "Ask a side question without interrupting the main task",
			askTitle: "btw · Side question",
			askHint: "Based on this conversation · not added to history",
			askHintBusy: "Answering… based on this conversation, not added to history",
			close: "Close (Esc)",
			closeAskAria: "Close side question panel",
			askPlaceholder: "Quick question, e.g. what was that config file called?",
			stop: "Stop",
			ask: "Ask",
			askAria: "Ask",
			followUp: "Follow up",
			followUpPlaceholder: "Ask a follow-up side question…",
			copy: "Copy",
			copied: "Copied",
			clear: "Clear",
			fork: "Fork",
			forking: "Forking…",
			forkTitle: "Fork into a new conversation (f)",
			forkFailed: "Fork failed: {detail}",
			forkUnavailable: "Conversation forking is not available in this session",
			keysLegend: "Space/Esc close · ↑↓ scroll · [/] history · r follow up · c copy · x clear · f fork",
			chipTitle: "btw side question · doesn't interrupt the main task (or type /btw in the composer)",
			notReady: "Plugin not ready",
			rpcFailed: "btw/{detail} failed",
			askTimeout: "Side question timed out (3 minutes) and was cancelled",
			noDefaultModel: "No default model configured (pick one in settings)",
			emptyQuestion: "Question is empty",
			askExpired: "Side question not found or expired",
		};

		const ZH = {
			cmdLabel: "侧问",
			cmdDescription: "不打断主任务，顺手问一句",
			askTitle: "btw · 侧问",
			askHint: "基于当前会话上下文 · 不进入历史",
			askHintBusy: "回答中…基于当前会话上下文，不进入历史",
			close: "关闭（Esc）",
			closeAskAria: "关闭侧问面板",
			askPlaceholder: "顺手问一句，比如：刚才定的配置文件叫什么？",
			stop: "停止",
			ask: "问",
			askAria: "提问",
			followUp: "追问",
			followUpPlaceholder: "继续追问一句…",
			copy: "复制",
			copied: "已复制",
			clear: "清空",
			fork: "分叉会话",
			forking: "正在分叉…",
			forkTitle: "分叉为新会话继续（f）",
			forkFailed: "分叉失败：{detail}",
			forkUnavailable: "当前会话不支持分叉",
			keysLegend: "Space/Esc 关闭 · ↑↓ 滚动 · [/] 历史 · r 追问 · c 复制 · x 清空 · f 分叉",
			chipTitle: "btw 侧问 · 不打断主任务（也可以在输入框输入 /btw）",
			notReady: "插件未就绪",
			rpcFailed: "btw/{detail} 失败",
			askTimeout: "侧问超时（3 分钟），已取消",
			noDefaultModel: "host 未配置默认模型（设置里选一个默认模型）",
			emptyQuestion: "问题为空",
			askExpired: "侧问任务不存在或已过期",
		};

		const KEY_RE = /^btw\.([A-Za-z]+)(?:\|([\s\S]*))?$/;
		function tr(t, raw) {
			if (typeof raw !== "string") return raw;
			const m = KEY_RE.exec(raw);
			if (m === null) return raw;
			return m[2] === undefined ? t(m[1]) : t(m[1], { detail: tr(t, m[2]) });
		}

		// ── pure history & keyboard state (Seam 2, tested directly in node --test) ──

		function pushExchange(historyBySession, sessionId, entry) {
			const prev = historyBySession[sessionId] ?? [];
			const next = [...prev, entry].slice(-MAX_HISTORY);
			return { ...historyBySession, [sessionId]: next };
		}

		function clearSessionHistory(historyBySession, sessionId) {
			if (!(sessionId in historyBySession)) return historyBySession;
			const next = { ...historyBySession };
			delete next[sessionId];
			return next;
		}

		function stepIndex(entries, currentIndex, delta) {
			if (!Array.isArray(entries) || entries.length === 0) return -1;
			const base = currentIndex < 0 || currentIndex >= entries.length ? entries.length - 1 : currentIndex;
			return Math.max(0, Math.min(entries.length - 1, base + delta));
		}

		/** Up to 5 dimmed earlier questions above the active entry (with their original indices). */
		function dimmedBefore(entries, activeIndex) {
			if (!Array.isArray(entries) || entries.length === 0) return [];
			const end = activeIndex >= 0 && activeIndex < entries.length ? activeIndex : entries.length;
			const start = Math.max(0, end - MAX_DIMMED);
			const out = [];
			for (let i = start; i < end; i++) out.push({ index: i, question: entries[i].question });
			return out;
		}

		/** Settled Q&A pairs for host-side replay or fork seeding (excludes errored or empty answers). */
		function replayHistoryOf(historyBySession, sessionId, maxLen) {
			const entries = historyBySession[sessionId];
			if (!Array.isArray(entries) || entries.length === 0) return [];
			const slice = typeof maxLen === "number" ? entries.slice(0, maxLen) : entries;
			return slice
				.filter((e) => !e.error && typeof e.answer === "string" && e.answer.trim() !== "")
				.slice(-MAX_HISTORY)
				.map((e) => ({ question: e.question, answer: e.answer }));
		}

		/** Pure keyboard transition for the open overlay card (returns null when key is ignored). */
		function keyAction(ev, viewState) {
			if (!ev || ev.isComposing || ev.keyCode === 229) return null;
			if (ev.ctrlKey || ev.metaKey || ev.altKey) return null;
			const key = ev.key;
			if (key === "Escape" || key === "Enter" || key === " ") return { type: "dismiss" };
			if (key === "ArrowUp") return { type: "scroll", delta: -1 };
			if (key === "ArrowDown") return { type: "scroll", delta: 1 };
			if ((key === "ArrowLeft" && ev.shiftKey) || key === "[" || (key === "Tab" && ev.shiftKey)) {
				return { type: "step", delta: -1 };
			}
			if ((key === "ArrowRight" && ev.shiftKey) || key === "]" || (key === "Tab" && !ev.shiftKey)) {
				return { type: "step", delta: 1 };
			}
			const lower = typeof key === "string" ? key.toLowerCase() : "";
			if (lower === "r") return { type: "followup" };
			if (lower === "c") return viewState.hasAnswer ? { type: "copy" } : null;
			if (lower === "x") return { type: "clear" };
			if (lower === "f") return viewState.canFork ? { type: "fork" } : null;
			return null;
		}

		// ── styles (injected once) ──────────────────────────────────────

		const CSS_ID = "@dsh-btw/client.css";
		const CSS = `
		/* ── side-question panel (composer dock row) ── */
		.dsh-btw-dock{width:100%;max-width:var(--dsh-composer-card-max-width,720px);margin:0 auto;padding:0 var(--dsh-composer-side-clearance,16px) 6px;}
		.dsh-btw-card{border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));background:var(--dsw-specific-input-major,#fff);border-radius:14px;box-shadow:var(--dsw-shadow-lv2,0 0 1px rgba(0,0,0,.2),0 0 4px rgba(0,0,0,.02));display:flex;flex-direction:column;overflow:hidden;font-family:var(--dsw-font-family,inherit);outline:none;}
		.dsh-btw-head{display:flex;align-items:center;gap:6px;padding:8px 12px 0;}
		.dsh-btw-title{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,#57585a);letter-spacing:.02em;flex:none;}
		.dsh-btw-pos{font-size:11px;color:var(--dsw-alias-label-tertiary,#81858c);font-variant-numeric:tabular-nums;flex:none;}
		.dsh-btw-hint{flex:1;min-width:0;font-size:11px;color:var(--dsw-alias-label-tertiary,#81858c);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
		.dsh-btw-act{flex:none;height:22px;padding:0 8px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.14));border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary,#57585a);cursor:pointer;font-size:11px;font-weight:500;font-family:inherit;line-height:20px;}
		.dsh-btw-act:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary,#0f1115);}
		.dsh-btw-act:disabled{opacity:.45;cursor:default;}
		.dsh-btw-x{flex:none;width:22px;height:22px;border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#57585a);cursor:pointer;font-size:14px;line-height:1;display:grid;place-items:center;}
		.dsh-btw-x:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary,#0f1115);}
		.dsh-btw-recent{display:flex;flex-direction:column;gap:2px;padding:6px 14px 0;}
		.dsh-btw-recent-item{border:none;background:transparent;padding:1px 0;text-align:left;cursor:pointer;font:inherit;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#81858c);opacity:.72;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
		.dsh-btw-recent-item:hover{opacity:1;color:var(--dsw-alias-label-secondary,#57585a);}
		.dsh-btw-asked{padding:6px 14px 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#57585a);white-space:pre-wrap;word-break:break-word;}
		.dsh-btw-asked-tag{font-weight:600;color:var(--dsw-alias-brand-text,#3964fe);margin-right:6px;}
		.dsh-btw-answer{padding:6px 14px 4px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary,#0f1115);word-break:break-word;max-height:42vh;overflow-y:auto;}
		.dsh-btw-answer.plain{white-space:pre-wrap;}
		.dsh-btw-answer:empty{display:none;}
		.dsh-btw-caret{display:inline-block;width:7px;height:14px;background:var(--dsw-alias-brand-text,#3964fe);vertical-align:-2px;margin-left:2px;animation:dsh-btw-caret .8s steps(2) infinite;}
		@keyframes dsh-btw-caret{0%,100%{opacity:1}50%{opacity:0}}
		.dsh-btw-err{color:var(--dsw-alias-state-error-primary,#e5484d);white-space:pre-wrap;}
		.dsh-btw-foot{display:flex;align-items:center;gap:8px;padding:4px 14px 8px;font-size:11px;color:var(--dsw-alias-label-tertiary,#81858c);}
		.dsh-btw-keys{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
		.dsh-btw-row{display:flex;align-items:flex-end;gap:8px;padding:8px 10px 10px;}
		.dsh-btw-q{flex:1;resize:none;border:none;outline:none;background:transparent;color:var(--dsw-alias-label-primary,#0f1115);font:inherit;font-size:14px;line-height:22px;padding:4px 6px;max-height:120px;}
		.dsh-btw-q::placeholder{color:var(--dsw-alias-label-caption,#a1a3a8);}
		.dsh-btw-go{flex:none;background:var(--dsw-alias-button-info-fill,#3964fe);color:#fff;cursor:pointer;border:none;border-radius:999px;height:30px;min-width:56px;font-size:12px;font-weight:500;}
		.dsh-btw-go:hover:not(:disabled){background:var(--dsw-alias-button-info-hover,#2b55e0);}
		.dsh-btw-go:disabled{opacity:.4;cursor:default;}
		.dsh-btw-go.ghost{background:transparent;color:var(--dsw-alias-label-secondary,#57585a);border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.14));}
		.dsh-btw-go.ghost:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary,#0f1115);}
		/* ── chip trigger beside the send button ── */
		.dsh-btw-chip{height:28px;padding:0 10px;border:none;border-radius:999px;background:var(--dsw-specific-selector,rgba(0,0,0,.05));color:var(--dsw-alias-label-secondary,#57585a);cursor:pointer;font-size:12px;font-weight:500;font-family:inherit;flex:none;}
		.dsh-btw-chip:hover{background:var(--dsw-alias-interactive-bg-hover-solid,rgba(0,0,0,.09));color:var(--dsw-alias-brand-text,#3964fe);}
		`;

		function injectCss() {
			if (document.querySelector(`style[data-plugin-css=${JSON.stringify(CSS_ID)}]`) !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = NS;
			tag.dataset.pluginCss = CSS_ID;
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}

		// ── shared plumbing ────────────────────────────────────────────

		const ctxRef = { current: null };
		const sessionSelections = new Map();

		function rpc(method, payload) {
			const ctx = ctxRef.current;
			if (ctx === null || ctx.connection === undefined) return Promise.reject(new Error("btw.notReady"));
			return ctx.connection.rpc.call("/api", RPC_PREFIX + method, payload).then((r) => {
				if (!r.ok) throw new Error(r.error?.message || `btw.rpcFailed|${method}`);
				return r.value;
			});
		}

		const msg = (e) => (e && e.message) || String(e);

		const selectionOf = (state, sessionId) => {
			const v = state.projectionsBySession?.[sessionId]?.values?.modelSelection;
			return v?.next ?? v?.lastUsed ?? undefined;
		};

		function createStore(initial) {
			const state = { ...initial };
			const listeners = new Set();
			const patch = (fields) => {
				Object.assign(state, fields);
				for (const fn of listeners) {
					try { fn(); } catch { /* broken listener never blocks */ }
				}
			};
			const use = () => {
				const force = useReducer((x) => x + 1, 0)[1];
				useEffect(() => {
					listeners.add(force);
					return () => { listeners.delete(force); };
				}, []);
				return state;
			};
			return { state, patch, use };
		}

		// ── side question store + actions ──────────────────────────────

		const ask = createStore({
			phase: "idle", // "idle" | "open" | "asking" | "done" | "error"
			sessionId: null,
			question: "",
			text: "",
			error: null,
			jobId: null,
			timer: null,
			historyBySession: {},
			activeIndex: -1,
			copied: false,
			composing: false,
			forking: false,
			forkError: null,
		});

		function stopAsk(cancelRemote) {
			const { jobId, timer } = ask.state;
			if (timer !== null) clearInterval(timer);
			if (cancelRemote && jobId !== null) rpc("askCancel", { jobId }).catch(() => { /* best effort */ });
		}

		function focusComposer() {
			if (typeof document === "undefined") return;
			const el = document.querySelector("[contenteditable='true'], textarea:not(.dsh-btw-q)");
			el?.focus?.({ preventScroll: true });
		}

		function closeAsk() {
			stopAsk(ask.state.phase === "asking");
			ask.patch({ phase: "idle", timer: null, jobId: null, copied: false, composing: false, forking: false, forkError: null });
			focusComposer();
		}

		function showEntryAt(sessionId, index) {
			const entries = ask.state.historyBySession[sessionId] ?? [];
			if (index < 0 || index >= entries.length) return;
			const entry = entries[index];
			ask.patch({
				phase: entry.error ? "error" : "done",
				sessionId,
				question: entry.question,
				text: entry.answer,
				error: entry.error,
				activeIndex: index,
				copied: false,
			});
		}

		function reopenAsk(sessionId) {
			const sid = sessionId ?? ask.state.sessionId ?? "";
			const entries = ask.state.historyBySession[sid] ?? [];
			if (entries.length > 0) {
				showEntryAt(sid, entries.length - 1);
				return;
			}
			ask.patch({
				phase: "open",
				sessionId: sid || null,
				question: "",
				text: "",
				error: null,
				activeIndex: -1,
				copied: false,
			});
		}

		function cancelAsk() {
			stopAsk(true);
			ask.patch({ phase: "done", timer: null });
		}

		function clearHistory(sessionId) {
			stopAsk(ask.state.phase === "asking");
			const sid = sessionId ?? ask.state.sessionId ?? "";
			ask.patch({
				historyBySession: clearSessionHistory(ask.state.historyBySession, sid),
				phase: "idle",
				question: "",
				text: "",
				error: null,
				jobId: null,
				timer: null,
				activeIndex: -1,
				copied: false,
			});
			focusComposer();
		}

		function stepHistory(sessionId, delta) {
			if (ask.state.phase === "asking") return;
			const entries = ask.state.historyBySession[sessionId] ?? [];
			const nextIdx = stepIndex(entries, ask.state.activeIndex, delta);
			if (nextIdx >= 0 && nextIdx !== ask.state.activeIndex) showEntryAt(sessionId, nextIdx);
		}

		function copyCurrentAnswer() {
			const text = ask.state.text;
			if (!text || typeof navigator === "undefined" || !navigator.clipboard?.writeText) return;
			navigator.clipboard.writeText(text).then(() => {
				ask.patch({ copied: true });
				setTimeout(() => { if (ask.state.copied) ask.patch({ copied: false }); }, 1500);
			}).catch(() => { /* clipboard permission denied */ });
		}

		function forkCurrent(sessionId) {
			const { phase, question, text, forking, historyBySession, activeIndex } = ask.state;
			if (phase !== "done" || !question || !text || forking) return;
			const sid = sessionId ?? ask.state.sessionId ?? "";
			const ctx = ctxRef.current;
			const sessions = ctx?.get?.("sessions") ?? ctx?.sessions;
			const uiWorkspace = ctx?.get?.("uiWorkspace") ?? ctx?.uiWorkspace;
			if (!sid || typeof sessions?.fork !== "function" || typeof uiWorkspace?.openSession !== "function") {
				ask.patch({ forkError: "btw.forkFailed|btw.forkUnavailable" });
				return;
			}
			const entries = replayHistoryOf(historyBySession, sid, activeIndex >= 0 ? activeIndex + 1 : undefined);
			if (entries.length === 0) entries.push({ question, answer: text });
			const selection = sessionSelections.get(sid);
			ask.patch({ forking: true, forkError: null });
			sessions.fork({ sessionId: sid, increaseTitle: true }).then((childId) =>
				rpc("seedFork", { sessionId: childId, entries, selection })
					.catch(() => { /* best effort: still open forked chat */ })
					.then(() => {
						ask.patch({ forking: false, forkError: null });
						uiWorkspace.openSession(childId);
					}),
			).catch((e) => {
				const detail = e?.rpcError?.message || msg(e);
				ask.patch({ forking: false, forkError: `btw.forkFailed|${detail}` });
			});
		}

		function startAsk(question, selection, sessionId) {
			const q = String(question || "").trim();
			if (q === "" || ask.state.phase === "asking") return;
			if (ask.state.timer !== null) clearInterval(ask.state.timer);
			const sid = sessionId ?? "";
			const resolvedSelection = selection ?? (sessionId !== undefined ? sessionSelections.get(sessionId) : undefined);
			const history = replayHistoryOf(ask.state.historyBySession, sid);
			ask.patch({
				phase: "asking",
				sessionId: sid || null,
				question: q,
				text: "",
				error: null,
				jobId: null,
				timer: null,
				activeIndex: -1,
				copied: false,
				composing: false,
				forking: false,
				forkError: null,
			});
			rpc("ask", { question: q, selection: resolvedSelection, sessionId, history }).then((r) => {
				const jobId = r.jobId;
				const timer = setInterval(() => {
					rpc("askPoll", { jobId }).then((p) => {
						if (p.done) {
							clearInterval(timer);
							const nextHistory = pushExchange(ask.state.historyBySession, sid, {
								question: q,
								answer: p.text || "",
								error: p.error || null,
							});
							ask.patch({
								text: p.text,
								error: p.error || null,
								phase: p.error ? "error" : "done",
								timer: null,
								historyBySession: nextHistory,
								activeIndex: nextHistory[sid].length - 1,
							});
						} else {
							ask.patch({ text: p.text, error: p.error || null });
						}
					}).catch((e) => {
						clearInterval(timer);
						ask.patch({ phase: "error", error: msg(e), timer: null });
					});
				}, POLL_MS);
				ask.patch({ jobId, timer });
			}).catch((e) => ask.patch({ phase: "error", error: msg(e) }));
		}

		// ── side-question panel (conversation.input.dock) ──────────────

		function BtwAskPanel(props) {
			const t = props.t;
			const s = ask.use();
			const selection = props.useSessions !== undefined ? props.useSessions((x) => selectionOf(x, props.sessionId)) : undefined;
			const [draft, setDraft] = useState("");
			const cardRef = useRef(null);
			const taRef = useRef(null);
			const answerRef = useRef(null);

			useEffect(() => {
				if (props.sessionId === undefined) return;
				if (selection !== undefined) sessionSelections.set(props.sessionId, selection);
				else sessionSelections.delete(props.sessionId);
			}, [props.sessionId, selection]);

			useEffect(() => {
				if (s.phase === "open" || s.composing) taRef.current?.focus({ preventScroll: true });
				else if (s.phase !== "idle") cardRef.current?.focus({ preventScroll: true });
			}, [s.phase, s.activeIndex, s.composing]);

			useLayoutEffect(() => {
				const el = answerRef.current;
				if (el !== null && s.phase === "asking") el.scrollTop = el.scrollHeight;
			}, [s.text, s.phase]);

			if (s.phase === "idle") return null;
			const sid = props.sessionId ?? "";
			if (s.sessionId !== null && props.sessionId !== undefined && s.sessionId !== props.sessionId) return null;

			const entries = s.historyBySession[sid] ?? [];
			const recent = s.phase === "open" ? [] : dimmedBefore(entries, s.activeIndex);
			const hasAnswer = s.error === null && s.text !== "";
			const canFork = s.phase === "done" && hasAnswer && !s.forking;
			const canFollowUp = s.phase === "done" || s.phase === "error";

			const submit = () => {
				const q = draft.trim();
				if (q === "" || s.phase === "asking") return;
				setDraft("");
				startAsk(q, selection, props.sessionId);
			};

			const onTextareaKey = (e) => {
				if (e.key === "Escape") {
					if (s.composing) { ask.patch({ composing: false }); return; }
					closeAsk();
					return;
				}
				if (e.key !== "Enter" || e.shiftKey) return;
				if (!e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) { e.preventDefault(); submit(); }
			};

			const onCardKey = (e) => {
				if (e.target?.tagName === "TEXTAREA" || e.target?.tagName === "INPUT") return;
				const action = keyAction(
					{ key: e.key, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, isComposing: e.nativeEvent?.isComposing, keyCode: e.nativeEvent?.keyCode },
					{ hasAnswer, canFork },
				);
				if (action === null) return;
				e.preventDefault();
				if (action.type === "dismiss") closeAsk();
				else if (action.type === "scroll" && answerRef.current !== null) answerRef.current.scrollTop += action.delta * SCROLL_PX;
				else if (action.type === "step") stepHistory(sid, action.delta);
				else if (action.type === "followup" && canFollowUp) ask.patch({ composing: true });
				else if (action.type === "copy") copyCurrentAnswer();
				else if (action.type === "clear") clearHistory(sid);
				else if (action.type === "fork") forkCurrent(sid);
			};

			const showFork = s.question !== "";
			const showInput = s.phase === "open" || (s.composing && canFollowUp);
			const posLabel = entries.length > 1 && s.activeIndex >= 0 ? `${s.activeIndex + 1}/${entries.length}` : null;

			const answerNode = s.error !== null
				? h("div", { className: "dsh-btw-answer dsh-btw-err" }, tr(t, s.error))
				: (s.text !== "" || s.phase === "asking")
					? h("div", { className: MarkdownText !== null ? "dsh-btw-answer" : "dsh-btw-answer plain", ref: answerRef },
						s.text !== ""
							? (MarkdownText !== null
								? h(MarkdownText, { text: s.text, streaming: s.phase === "asking", variant: "compact" })
								: s.text)
							: null,
						s.phase === "asking" ? h("span", { className: "dsh-btw-caret" }) : null)
					: null;

			return h("div", { className: "dsh-btw-dock" },
				h("div", { className: "dsh-btw-card", ref: cardRef, tabIndex: -1, onKeyDown: onCardKey },
					h("div", { className: "dsh-btw-head" },
						h("span", { className: "dsh-btw-title" }, t("askTitle")),
						posLabel !== null ? h("span", { className: "dsh-btw-pos" }, posLabel) : null,
						h("span", { className: "dsh-btw-hint" },
							s.phase === "asking" ? t("askHintBusy") : t("askHint")),
						canFollowUp && !s.composing
							? h("button", { type: "button", className: "dsh-btw-act", onClick: () => ask.patch({ composing: true }) }, t("followUp"))
							: null,
						hasAnswer
							? h("button", { type: "button", className: "dsh-btw-act", onClick: copyCurrentAnswer },
								s.copied ? t("copied") : t("copy"))
							: null,
						entries.length > 0 && s.phase !== "asking"
							? h("button", { type: "button", className: "dsh-btw-act", onClick: () => clearHistory(sid) }, t("clear"))
							: null,
						showFork
							? h("button", {
								type: "button",
								className: "dsh-btw-act",
								disabled: !canFork,
								onClick: () => forkCurrent(sid),
								title: t("forkTitle"),
							}, s.forking ? t("forking") : t("fork"))
							: null,
						s.phase === "asking"
							? h("button", { type: "button", className: "dsh-btw-act", onClick: cancelAsk }, t("stop"))
							: null,
						h("button", {
							type: "button",
							className: "dsh-btw-x",
							title: t("close"),
							onClick: closeAsk,
							"aria-label": t("closeAskAria"),
						}, "×"),
					),
					recent.length > 0
						? h("div", { className: "dsh-btw-recent" },
							...recent.map((item) => h("button", {
								key: item.index,
								type: "button",
								className: "dsh-btw-recent-item",
								onClick: () => showEntryAt(sid, item.index),
							}, `/btw ${item.question}`)))
						: null,
					s.question !== ""
						? h("div", { className: "dsh-btw-asked" },
							h("span", { className: "dsh-btw-asked-tag" }, "/btw"),
							s.question)
						: null,
					answerNode,
					s.forkError !== null ? h("div", { className: "dsh-btw-answer dsh-btw-err" }, tr(t, s.forkError)) : null,
					showInput
						? h("div", { className: "dsh-btw-row" },
							h("textarea", {
								className: "dsh-btw-q",
								ref: taRef,
								value: draft,
								rows: 1,
								placeholder: s.composing ? t("followUpPlaceholder") : t("askPlaceholder"),
								onChange: (e) => { setDraft(e.target.value); },
								onKeyDown: onTextareaKey,
							}),
							h("button", {
								type: "button",
								className: "dsh-btw-go",
								onClick: submit,
								disabled: draft.trim() === "",
								"aria-label": t("askAria"),
							}, t("ask")))
						: h("div", { className: "dsh-btw-foot" },
							h("span", { className: "dsh-btw-keys" }, t("keysLegend"))),
				),
			);
		}

		// ── chip trigger (conversation.input.right) ────────────────────

		function BtwTrigger(props) {
			const t = props.t;
			const s = ask.use();
			if (s.phase !== "idle" && (s.sessionId === null || s.sessionId === props.sessionId)) return null;
			return h("button", {
				type: "button",
				className: "dsh-btw-chip",
				title: t("chipTitle"),
				onClick: () => { reopenAsk(props.sessionId); },
			}, "btw");
		}

		// ── plugin entry ───────────────────────────────────────────────

		function apply(ctx) {
			ctxRef.current = ctx;
			injectCss();

			ctx.effect(() => ctx.locale.register(NS, { en: EN, zh: ZH }), "btw: dictionary");

			ctx.inject(["inputTriggers"], (scope) => {
				const t = ctx.locale.bind(NS);
				const btwClaim = (session) => ({
					name: "btw",
					token: "/btw ",
					hint: t("askPlaceholder"),
					submit: (args) => {
						const q = String(args || "").trim();
						if (q === "") reopenAsk(session?.sessionId);
						else startAsk(q, undefined, session?.sessionId);
						return Promise.resolve({ kind: "success" });
					},
				});

				scope.effect(() => scope.inputTriggers.registerSource({
					trigger: "/",
					name: "btw",
					order: -10,
					candidates: (_session, req) => {
						if (req.position !== "leading") return [];
						const q = String(req.query || "").trim().toLowerCase();
						const label = t("cmdLabel");
						if (q !== "" && !"btw".includes(q) && !label.toLowerCase().includes(q)) return [];
						return [{
							name: "btw",
							label,
							description: t("cmdDescription"),
							hint: t("askPlaceholder"),
						}];
					},
					onPick: (pick) => ({ claim: btwClaim(pick.session) }),
					matchSpace: (session, token) => (token === "/btw" ? { claim: btwClaim(session) } : undefined),
					matchClaim: (session, token) => (token === "/btw" ? btwClaim(session) : undefined),
					matchEnter: (session, line) => {
						const trimmed = String(line || "").trim();
						if (trimmed === "/btw" || /^\/btw\s+/.test(trimmed)) {
							return { claim: btwClaim(session) };
						}
						return undefined;
					},
				}), "btw: /btw slash source");
			});

			if (ctx.slots !== undefined) {
				ctx.effect(() => ctx.slots.inject("conversation.input.dock", () =>
					ctx.slots.register({ name: "conversation.input.dock", id: "btw-ask", order: 8, locale: NS }, BtwAskPanel)), "btw: ask panel");
				ctx.effect(() => ctx.slots.inject("conversation.input.right", () =>
					ctx.slots.register({ name: "conversation.input.right", id: "btw-trigger", order: 5, locale: NS }, BtwTrigger)), "btw: chip trigger");
			}

			ctx.effect(() => () => {
				if (ask.state.timer !== null) clearInterval(ask.state.timer);
				sessionSelections.clear();
				ctxRef.current = null;
			});
		}

		return {
			inject: ["slots", "connection", "locale"],
			apply,
			_state: {
				MAX_HISTORY,
				MAX_DIMMED,
				EN,
				ZH,
				pushExchange,
				clearSessionHistory,
				stepIndex,
				dimmedBefore,
				replayHistoryOf,
				keyAction,
			},
		};
	},
});
