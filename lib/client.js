/**
 * dsh-btw — browser half (zero-build: hand-maintained source AND shipped
 * artifact, in the window.__ModuleLoader__ handoff format).
 *
 * Side question surface: a transient panel stacked above the composer card
 * (`conversation.input.dock`) that bypasses the main session.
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

		const RPC_PREFIX = "btw/";
		const POLL_MS = 250;
		const NS = "dsh-btw";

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
			chipTitle: "btw 侧问 · 不打断主任务（也可以在输入框输入 /btw）",
			notReady: "插件未就绪",
			rpcFailed: "btw/{detail} 失败",
			askTimeout: "侧问超时（3 分钟），已取消",
			noDefaultModel: "host 未配置默认模型（设置里选一个默认模型）",
			emptyQuestion: "问题为空",
			askExpired: "侧问任务不存在或已过期",
		};

		/** The host returns stable `btw.<key>[|detail]` messages; translate them at render time
		 *  (a detail may itself be a key). Anything else is shown as-is. */
		const KEY_RE = /^btw\.([A-Za-z]+)(?:\|([\s\S]*))?$/;
		function tr(t, raw) {
			if (typeof raw !== "string") return raw;
			const m = KEY_RE.exec(raw);
			if (m === null) return raw;
			return m[2] === undefined ? t(m[1]) : t(m[1], { detail: tr(t, m[2]) });
		}

		// ── styles (injected once) ──────────────────────────────────────

		const CSS_ID = "@dsh-btw/client.css";
		const CSS = `
		/* ── side-question panel (composer dock row) ── */
		.dsh-btw-dock{width:100%;max-width:var(--dsh-composer-card-max-width,720px);margin:0 auto;padding:0 var(--dsh-composer-side-clearance,16px) 6px;}
		.dsh-btw-card{border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));background:var(--dsw-specific-input-major,#fff);border-radius:14px;box-shadow:var(--dsw-shadow-lv2,0 0 1px rgba(0,0,0,.2),0 0 4px rgba(0,0,0,.02));display:flex;flex-direction:column;overflow:hidden;font-family:var(--dsw-font-family,inherit);}
		.dsh-btw-head{display:flex;align-items:center;gap:8px;padding:8px 12px 0;}
		.dsh-btw-title{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,#57585a);letter-spacing:.02em;}
		.dsh-btw-hint{flex:1;min-width:0;font-size:11px;color:var(--dsw-alias-label-tertiary,#81858c);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
		.dsh-btw-x{flex:none;width:22px;height:22px;border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#57585a);cursor:pointer;font-size:14px;line-height:1;display:grid;place-items:center;}
		.dsh-btw-x:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary,#0f1115);}
		.dsh-btw-answer{padding:6px 14px 2px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary,#0f1115);white-space:pre-wrap;word-break:break-word;max-height:40vh;overflow-y:auto;}
		.dsh-btw-answer:empty{display:none;}
		.dsh-btw-answer .dsh-btw-caret{display:inline-block;width:7px;height:14px;background:var(--dsw-alias-brand-text,#3964fe);vertical-align:-2px;margin-left:2px;animation:dsh-btw-caret .8s steps(2) infinite;}
		@keyframes dsh-btw-caret{0%,100%{opacity:1}50%{opacity:0}}
		.dsh-btw-err{color:var(--dsw-alias-state-error-primary,#e5484d);}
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

		function rpc(method, payload) {
			const ctx = ctxRef.current;
			if (ctx === null || ctx.connection === undefined) return Promise.reject(new Error("btw.notReady"));
			return ctx.connection.rpc.call("/api", RPC_PREFIX + method, payload).then((r) => {
				if (!r.ok) throw new Error(r.error?.message || `btw.rpcFailed|${method}`);
				return r.value;
			});
		}

		const msg = (e) => (e && e.message) || String(e);

		/** The model the open session has selected (what the composer's model pill shows), or undefined. */
		const selectionOf = (state, sessionId) => {
			const v = state.projectionsBySession?.[sessionId]?.values?.modelSelection;
			return v?.next ?? v?.lastUsed ?? undefined;
		};

		/** Tiny observable store: mutate + emit, subscribe via useReducer. */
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

		const ask = createStore({ phase: "idle", question: "", text: "", error: null, jobId: null, timer: null });

		function resetAsk() {
			if (ask.state.timer !== null) clearInterval(ask.state.timer);
			ask.patch({ phase: "idle", question: "", text: "", error: null, jobId: null, timer: null });
		}

		function cancelAsk() {
			const { jobId, timer } = ask.state;
			if (timer !== null) clearInterval(timer);
			if (jobId !== null) rpc("askCancel", { jobId }).catch(() => { /* best effort */ });
			ask.patch({ phase: "done", timer: null });
		}

		function startAsk(question, transcript, selection, sessionId) {
			if (ask.state.phase === "asking") return;
			if (ask.state.timer !== null) clearInterval(ask.state.timer);
			ask.patch({ phase: "asking", question, text: "", error: null, jobId: null, timer: null });
			rpc("ask", { question, transcript, selection, sessionId }).then((r) => {
				const jobId = r.jobId;
				const timer = setInterval(() => {
					rpc("askPoll", { jobId }).then((p) => {
						ask.patch({ text: p.text, error: p.error || null });
						if (p.done) {
							clearInterval(timer);
							ask.patch({ phase: p.error ? "error" : "done", timer: null });
						}
					}).catch((e) => {
						clearInterval(timer);
						ask.patch({ phase: "error", error: msg(e), timer: null });
					});
				}, POLL_MS);
				ask.patch({ jobId, timer });
			}).catch((e) => ask.patch({ phase: "error", error: msg(e) }));
		}

		/** Plain-text transcript of the conversation for the one-shot prefix, from the chat snapshot
		 *  (`useChat`): `nodes` is a Map-like store (`get(key)`) read in display `order`; user nodes hold `data.content[{type:"text"}]`,
		 *  assistant nodes (`assistant-step`) hold `data.blocks[{kind:"text"}]`. */
		function transcriptOf(chat) {
			if (chat === null || typeof chat !== "object" || typeof chat.nodes?.get !== "function" || !Array.isArray(chat.order)) return "";
			const clip = (t, n) => (t.length > n ? t.slice(0, n) + "…" : t);
			const textOf = (blocks, field, value) => (Array.isArray(blocks) ? blocks : [])
				.filter((b) => b !== null && typeof b === "object" && b[field] === value && typeof b.text === "string")
				.map((b) => b.text).join("");
			const lines = [];
			for (const key of chat.order) {
				const node = chat.nodes.get(key);
				if (node === undefined) continue;
				if (node.kind === "user") {
					const t = textOf(node.data?.content, "type", "text");
					if (t.trim() !== "") lines.push("User: " + clip(t, 1600));
				} else if (node.kind === "assistant-step") {
					const t = textOf(node.data?.blocks, "kind", "text");
					if (t.trim() !== "") lines.push("Assistant: " + clip(t, 1600));
				}
			}
			const recent = lines.length > 14 ? ["…", ...lines.slice(-14)] : lines;
			return recent.join("\n\n");
		}

		// ── side-question panel (conversation.input.dock) ──────────────

		function BtwAskPanel(props) {
			const t = props.t;
			const s = ask.use();
			const chat = useRef(null);
			if (props.useChat !== undefined) props.useChat((c) => { chat.current = c; return c.order.length; });
			const selection = props.useSessions !== undefined ? props.useSessions((x) => selectionOf(x, props.sessionId)) : undefined;
			const [draft, setDraft] = useState("");
			const taRef = useRef(null);
			const answerRef = useRef(null);
			const armed = useRef(true);
			const pendingCarried = useRef("");

			// "/btw …" in the main composer opens the panel and moves the whole
			// question over (not just the prefix) so the main draft stays clean.
			const input = props.useInput !== undefined ? props.useInput((x) => x) : null;
			const draftText = input !== null && input !== undefined ? input.draft : null;
			useEffect(() => {
				if (props.inputActions === undefined || draftText === null) return;
				if (armed.current && /^\/btw(\s|$)/.test(draftText)) {
					armed.current = false;
					const carried = draftText.replace(/^\/btw\s*/, "");
					props.inputActions.setDraft("");
					if (ask.state.phase === "idle") ask.patch({ phase: "open" });
					if (carried !== "") pendingCarried.current = carried;
					requestAnimationFrame(() => taRef.current?.focus({ preventScroll: true }));
				} else if (!/^\/btw/.test(draftText)) {
					armed.current = true;
				}
			}, [draftText, props.inputActions]);

			useEffect(() => {
				if (s.phase === "open") {
					if (pendingCarried.current !== "") {
						setDraft(pendingCarried.current);
						pendingCarried.current = "";
					}
					taRef.current?.focus({ preventScroll: true });
				}
			}, [s.phase]);

			useLayoutEffect(() => {
				const el = answerRef.current;
				if (el !== null) el.scrollTop = el.scrollHeight;
			}, [s.text]);

			if (s.phase === "idle") return null;

			const submit = () => {
				const q = draft.trim();
				if (q === "" || s.phase === "asking") return;
				setDraft("");
				startAsk(q, transcriptOf(chat.current), selection, props.sessionId);
			};
			const onKey = (e) => {
				if (e.key === "Escape") { resetAsk(); return; }
				if (e.key !== "Enter" || e.shiftKey) return;
				if (!e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) { e.preventDefault(); submit(); }
			};

			return h("div", { className: "dsh-btw-dock" },
				h("div", { className: "dsh-btw-card" },
					h("div", { className: "dsh-btw-head" },
						h("span", { className: "dsh-btw-title" }, t("askTitle")),
						h("span", { className: "dsh-btw-hint" },
							s.phase === "asking" ? t("askHintBusy") : t("askHint")),
						h("button", {
							className: "dsh-btw-x", title: t("close"), onClick: resetAsk,
							"aria-label": t("closeAskAria"),
						}, "×"),
					),
					s.error !== null
						? h("div", { className: "dsh-btw-answer dsh-btw-err" }, tr(t, s.error))
						: h("div", { className: "dsh-btw-answer", ref: answerRef },
							s.text,
							s.phase === "asking" ? h("span", { className: "dsh-btw-caret" }) : null),
					h("div", { className: "dsh-btw-row" },
						h("textarea", {
							className: "dsh-btw-q",
							ref: taRef,
							value: draft,
							rows: 1,
							placeholder: t("askPlaceholder"),
							onChange: (e) => { setDraft(e.target.value); },
							onKeyDown: onKey,
						}),
						s.phase === "asking"
							? h("button", { className: "dsh-btw-go ghost", onClick: cancelAsk }, t("stop"))
							: h("button", {
								className: "dsh-btw-go",
								onClick: submit,
								disabled: draft.trim() === "",
								"aria-label": t("askAria"),
							}, t("ask")),
					),
				),
			);
		}

		// ── chip trigger (conversation.input.right) ────────────────────

		function BtwTrigger(props) {
			const t = props.t;
			const s = ask.use();
			if (s.phase !== "idle") return null;
			return h("button", {
				type: "button",
				className: "dsh-btw-chip",
				title: t("chipTitle"),
				onClick: () => { ask.patch({ phase: "open" }); },
			}, "btw");
		}

		// ── plugin entry ───────────────────────────────────────────────

		/** Every seat goes through slots.inject (which returns a Fiber), because the
		 *  slots are declared by other packages and entry order is not guaranteed. */
		function apply(ctx) {
			ctxRef.current = ctx;
			injectCss();

			ctx.effect(() => ctx.locale.register(NS, { en: EN, zh: ZH }), "btw: dictionary");

			// Offer /btw in the "/" menu. commandUi comes from another package, so wait for it.
			ctx.inject(["commandUi"], (scope) => {
				const t = ctx.locale.bind(NS);
				scope.effect(() => scope.commandUi.register({
					name: "btw",
					available: () => true,
					label: () => t("cmdLabel"),
					description: () => t("cmdDescription"),
					ui: { kind: "action", run: () => { if (ask.state.phase === "idle") ask.patch({ phase: "open" }); } },
				}), "btw: /btw command");
			});

			if (ctx.slots !== undefined) {
				ctx.effect(() => ctx.slots.inject("conversation.input.dock", () =>
					ctx.slots.register({ name: "conversation.input.dock", id: "btw-ask", order: 8, locale: NS }, BtwAskPanel)), "btw: ask panel");
				ctx.effect(() => ctx.slots.inject("conversation.input.right", () =>
					ctx.slots.register({ name: "conversation.input.right", id: "btw-trigger", order: 5, locale: NS }, BtwTrigger)), "btw: chip trigger");
			}

			ctx.effect(() => () => {
				if (ask.state.timer !== null) clearInterval(ask.state.timer);
				ctxRef.current = null;
			});
		}

		return { inject: ["slots", "connection", "locale"], apply };
	},
});
