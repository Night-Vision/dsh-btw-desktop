import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

function loadClientPlugin({ withPrimitives = true } = {}) {
	const src = fs.readFileSync(path.resolve("lib/client.js"), "utf8");
	let loaded = null;
	const createdStyles = [];
	const sandbox = {
		window: {
			__ModuleLoader__: {
				load(def) { loaded = def; },
			},
		},
		document: {
			querySelector() { return null; },
			createElement(tag) {
				return { tag, dataset: {}, textContent: "" };
			},
			head: {
				appendChild(el) { createdStyles.push(el); },
			},
		},
		setInterval,
		clearInterval,
		setTimeout,
		clearTimeout,
		Promise,
		Map,
		Set,
		Error,
		Object,
		Array,
		String,
		Math,
		JSON,
		RegExp,
	};
	vm.runInNewContext(src, sandbox, { filename: "lib/client.js" });
	assert.ok(loaded, "module loader received plugin definition");
	assert.equal(loaded.id, "dsh-btw");

	const MarkdownText = function MarkdownText(props) { return { type: "MarkdownText", props }; };
	const fakeReact = {
		createElement(type, props, ...children) { return { type, props, children }; },
		useEffect() {},
		useLayoutEffect() {},
		useRef(v) { return { current: v }; },
		useState(v) { return [v, () => {}]; },
		useReducer(_r, v) { return [v, () => {}]; },
	};

	const plugin = loaded.factory((id) => {
		if (id === "react") return fakeReact;
		if (id === "@deepseek-ai/dsh-client-ui-primitives") {
			if (!withPrimitives) throw new Error("not found");
			return { MarkdownText };
		}
		throw new Error(`unexpected require: ${id}`);
	});

	return { plugin, MarkdownText, createdStyles };
}

function createClientCtx() {
	const rpcCalls = [];
	const slashSources = [];
	const registeredSlots = [];
	const locales = {};
	const disposers = [];

	const ctx = {
		locale: {
			register(ns, dict) { locales[ns] = dict; return () => {}; },
			bind(ns) {
				return (key) => locales[ns]?.en?.[key] ?? key;
			},
		},
		connection: {
			rpc: {
				call(channel, method, payload) {
					rpcCalls.push({ channel, method, payload });
					if (method === "btw/ask") return Promise.resolve({ ok: true, value: { jobId: "j1" } });
					if (method === "btw/askPoll") return Promise.resolve({ ok: true, value: { text: "ok", done: true, error: null } });
					return Promise.resolve({ ok: true, value: { ok: true } });
				},
			},
		},
		slots: {
			inject(_name, fn) { fn(); return () => {}; },
			register(meta, component) { registeredSlots.push({ meta, component }); return () => {}; },
		},
		inputTriggers: {
			registerSource(src) { slashSources.push(src); return () => {}; },
		},
		effect(fn) {
			const dispose = fn();
			if (typeof dispose === "function") disposers.push(dispose);
			return () => { if (typeof dispose === "function") dispose(); };
		},
		inject(deps, fn) {
			if (deps.every((d) => ctx[d] !== undefined)) fn(ctx);
		},
		_meta: {
			registeredSlots,
			disposeAll() { while (disposers.length) disposers.pop()(); },
		},
	};

	return { ctx, rpcCalls, slashSources, registeredSlots };
}

test("client registers /btw inputTriggers slash source, dock panel, and btw chip", () => {
	const { plugin } = loadClientPlugin();
	const { ctx, slashSources, registeredSlots } = createClientCtx();
	plugin.apply(ctx);

	assert.equal(slashSources.length, 1);
	assert.equal(slashSources[0].trigger, "/");
	assert.equal(slashSources[0].name, "btw");
	assert.deepEqual(
		registeredSlots.map((s) => `${s.meta.name}:${s.meta.id}`),
		["conversation.input.dock:btw-ask", "conversation.input.right:btw-trigger"],
	);
	ctx._meta.disposeAll();
});

test("package.json injects input-trigger and drops ui-commands and redundant ui-primitives manifest entries", () => {
	const pkg = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8"));
	const inj = pkg.dsh.client.inject;
	assert.ok(inj.includes("@deepseek-ai/dsh-client-input-trigger"));
	assert.equal(inj.includes("@deepseek-ai/dsh-client-ui-commands"), false);
	assert.equal(inj.includes("@deepseek-ai/dsh-client-ui-primitives"), false);
	assert.equal(pkg.dsh.client.external, undefined);
});

test("MarkdownText wrapped in React.memo (typeof === 'object' with $$typeof) is accepted and rendered", async () => {
	const src = fs.readFileSync(path.resolve("lib/client.js"), "utf8");
	let loaded = null;
	const sandbox = {
		window: { __ModuleLoader__: { load(def) { loaded = def; } } },
		document: { querySelector: () => null, createElement: () => ({ dataset: {}, textContent: "" }), head: { appendChild() {} } },
		setInterval, clearInterval, setTimeout, clearTimeout, Promise, Map, Set, Error, Object, Array, String, Math, JSON, RegExp, Symbol,
	};
	vm.runInNewContext(src, sandbox, { filename: "lib/client.js" });

	const memoMarkdownText = { $$typeof: Symbol.for("react.memo"), type: (props) => props };
	const fakeReact = {
		createElement(type, props, ...children) { return { type, props, children }; },
		useEffect() {},
		useLayoutEffect() {},
		useRef(v) { return { current: v }; },
		useState(v) { return [v, () => {}]; },
		useReducer(_r, v) { return [v, () => {}]; },
	};
	const plugin = loaded.factory((id) => {
		if (id === "react") return fakeReact;
		if (id === "@deepseek-ai/dsh-client-ui-primitives") return { MarkdownText: memoMarkdownText };
		throw new Error(`unexpected require: ${id}`);
	});

	const { ctx, slashSources } = createClientCtx();
	plugin.apply(ctx);
	await slashSources[0].matchEnter({ sessionId: "s-md" }, "/btw table").claim.submit("table");
	await new Promise((r) => setTimeout(r, 300));

	const dock = ctx._meta.registeredSlots.find((s) => s.meta.id === "btw-ask");
	const tree = dock.component({ t: ctx.locale.bind("dsh-btw"), sessionId: "s-md" });
	const nodes = [];
	(function walk(n) {
		if (!n || typeof n !== "object") return;
		nodes.push(n);
		if (Array.isArray(n.children)) n.children.forEach(walk);
	})(tree);
	assert.ok(nodes.some((n) => n.type === memoMarkdownText), "React.memo MarkdownText rendered instead of plain fallback");
	ctx._meta.disposeAll();
});

test("slash source claims /btw in composer, renders Fork + Stop, and cancels cleanly via stopAsk", async () => {
	const { plugin, MarkdownText } = loadClientPlugin();
	const { ctx, rpcCalls, slashSources } = createClientCtx();
	plugin.apply(ctx);

	const src = slashSources[0];
	const cands = src.candidates({ sessionId: "s-main" }, { position: "leading", query: "bt" });
	assert.equal(cands.length, 1);
	assert.equal(cands[0].name, "btw");
	assert.equal(src.candidates({ sessionId: "s-main" }, { position: "inline", query: "btw" }).length, 0);

	const space = src.matchSpace({ sessionId: "s-main" }, "/btw");
	assert.equal(space.claim.token, "/btw ");
	assert.equal(src.matchSpace({ sessionId: "s-main" }, "/other"), undefined);

	const enter = src.matchEnter({ sessionId: "s-main" }, "/btw what is the config file?");
	assert.ok(enter?.claim);
	const res = await enter.claim.submit("what is the config file?");
	assert.equal(res.kind, "success");

	assert.equal(rpcCalls.length, 1);
	assert.equal(rpcCalls[0].method, "btw/ask");
	assert.equal(rpcCalls[0].payload.question, "what is the config file?");
	assert.equal(rpcCalls[0].payload.sessionId, "s-main");
	assert.equal(rpcCalls[0].payload.history.length, 0);
	assert.equal("transcript" in rpcCalls[0].payload, false);

	const { registeredSlots, disposeAll } = ctx._meta;
	const dock = registeredSlots.find((s) => s.meta.id === "btw-ask");
	const walk = (root) => {
		const out = [];
		(function visit(n) {
			if (!n || typeof n !== "object") return;
			out.push(n);
			if (Array.isArray(n.children)) n.children.forEach(visit);
		})(root);
		return out;
	};

	const tree = dock.component({ t: ctx.locale.bind("dsh-btw"), sessionId: "s-main" });
	assert.ok(tree, "dock panel renders once entering answering stage");
	const nodes = walk(tree);
	assert.ok(nodes.some((n) => n.type === "button" && n.children?.includes("Fork")), "Fork button rendered");
	const stopBtn = nodes.find((n) => n.type === "button" && n.children?.includes("Stop"));
	assert.ok(stopBtn, "Stop button rendered while asking");
	assert.equal(nodes.some((n) => n.type === "textarea"), false, "no textarea inside answering card");

	// Subagent transcript does not see main session's active card
	assert.equal(dock.component({ t: ctx.locale.bind("dsh-btw"), sessionId: "s-sub-1" }), null);

	await new Promise((r) => setImmediate(r));
	stopBtn.props.onClick();
	assert.ok(rpcCalls.some((c) => c.method === "btw/askCancel" && c.payload.jobId === "j1"), "Stop triggers askCancel");

	const afterStop = walk(dock.component({ t: ctx.locale.bind("dsh-btw"), sessionId: "s-main" }));
	const closeBtn = afterStop.find((n) => n.type === "button" && n.props?.className === "dsh-btw-x");
	closeBtn.props.onClick();
	assert.equal(dock.component({ t: ctx.locale.bind("dsh-btw"), sessionId: "s-main" }), null);

	assert.equal(typeof MarkdownText, "function");
	disposeAll();
});

// ── Seam 2: Pure client history & keyboard reducer tests ────────────

test("Seam 2: ring cap at 20 per sessionId, 5 dimmed visible rows, and main vs subagent isolation", () => {
	const { plugin } = loadClientPlugin();
	const { pushExchange, clearSessionHistory, stepIndex, dimmedBefore, replayHistoryOf } = plugin._state;

	let hist = {};
	for (let i = 1; i <= 25; i++) {
		hist = pushExchange(hist, "s-main", { question: `q${i}`, answer: `a${i}`, error: null });
	}
	hist = pushExchange(hist, "s-sub", { question: "sub-q1", answer: "sub-a1", error: null });
	hist = pushExchange(hist, "s-sub", { question: "sub-err", answer: "", error: "boom" });

	assert.equal(hist["s-main"].length, 20);
	assert.equal(hist["s-main"][0].question, "q6");
	assert.equal(hist["s-main"][19].question, "q25");

	// Subagent history is isolated
	assert.equal(hist["s-sub"].length, 2);
	const subReplay = replayHistoryOf(hist, "s-sub");
	assert.equal(subReplay.length, 1);
	assert.equal(subReplay[0].question, "sub-q1");

	// Up to 5 dimmed questions above active index
	const dimmed = dimmedBefore(hist["s-main"], 19);
	assert.equal(dimmed.length, 5);
	assert.deepEqual(Array.from(dimmed, (d) => d.question), ["q20", "q21", "q22", "q23", "q24"]);
	assert.equal(dimmedBefore(hist["s-main"], 2).length, 2);

	// Step bounds
	assert.equal(stepIndex(hist["s-main"], 19, 1), 19);
	assert.equal(stepIndex(hist["s-main"], 19, -1), 18);
	assert.equal(stepIndex(hist["s-main"], 0, -1), 0);

	// Clear only clears target session
	hist = clearSessionHistory(hist, "s-main");
	assert.equal(hist["s-main"], undefined);
	assert.equal(hist["s-sub"].length, 2);
});

test("Seam 2: keyboard contract (dismiss, scroll, step, copy, clear, fork) and EN/ZH parity", () => {
	const { plugin } = loadClientPlugin();
	const { keyAction, EN, ZH } = plugin._state;

	const settled = { hasAnswer: true, canFork: true };
	const streaming = { hasAnswer: false, canFork: false };

	assert.equal(keyAction({ key: " " }, settled).type, "dismiss");
	assert.equal(keyAction({ key: "Enter" }, settled).type, "dismiss");
	assert.equal(keyAction({ key: "Escape" }, settled).type, "dismiss");

	assert.equal(keyAction({ key: "ArrowUp" }, settled).delta, -1);
	assert.equal(keyAction({ key: "ArrowDown" }, settled).delta, 1);

	assert.equal(keyAction({ key: "ArrowLeft", shiftKey: true }, settled).delta, -1);
	assert.equal(keyAction({ key: "[" }, settled).delta, -1);
	assert.equal(keyAction({ key: "Tab", shiftKey: true }, settled).delta, -1);

	assert.equal(keyAction({ key: "ArrowRight", shiftKey: true }, settled).delta, 1);
	assert.equal(keyAction({ key: "]" }, settled).delta, 1);
	assert.equal(keyAction({ key: "Tab", shiftKey: false }, settled).delta, 1);

	assert.equal(keyAction({ key: "c" }, settled).type, "copy");
	assert.equal(keyAction({ key: "c" }, streaming), null);
	assert.equal(keyAction({ key: "x" }, settled).type, "clear");
	assert.equal(keyAction({ key: "f" }, settled).type, "fork");
	assert.equal(keyAction({ key: "f" }, streaming), null);

	// Modifiers and IME composition are ignored
	assert.equal(keyAction({ key: "c", metaKey: true }, settled), null);
	assert.equal(keyAction({ key: "x", ctrlKey: true }, settled), null);
	assert.equal(keyAction({ key: "Enter", isComposing: true }, settled), null);

	// EN and ZH dictionaries have identical key sets
	assert.deepEqual(Object.keys(EN).sort(), Object.keys(ZH).sort());
});

test("Fork seeds Q&A into forked conversation, keeps original btw open, and Follow up opens inline composer", async () => {
	const { plugin } = loadClientPlugin();
	const { ctx, rpcCalls, slashSources, registeredSlots } = createClientCtx();
	const forkCalls = [];
	const openedSessions = [];

	ctx.sessions = {
		async fork(opts) {
			forkCalls.push(opts);
			return "s-forked-1";
		},
	};
	ctx.uiWorkspace = {
		openSession(id) { openedSessions.push(id); },
	};
	ctx.get = (name) => ctx[name];

	plugin.apply(ctx);
	await slashSources[0].matchEnter({ sessionId: "s-main" }, "/btw explain config").claim.submit("explain config");
	await new Promise((r) => setTimeout(r, 300));
	await slashSources[0].matchEnter({ sessionId: "s-main" }, "/btw add 789").claim.submit("add 789");
	await new Promise((r) => setTimeout(r, 300));

	const dock = registeredSlots.find((s) => s.meta.id === "btw-ask");
	const walk = (root) => {
		const out = [];
		(function visit(n) {
			if (!n || typeof n !== "object") return;
			out.push(n);
			if (Array.isArray(n.children)) n.children.forEach(visit);
		})(root);
		return out;
	};

	const nodes = walk(dock.component({ t: ctx.locale.bind("dsh-btw"), sessionId: "s-main" }));
	const followUpBtn = nodes.find((n) => n.type === "button" && n.children?.includes("Follow up"));
	assert.ok(followUpBtn, "Follow up button rendered on settled answer");
	followUpBtn.props.onClick();
	const withInput = walk(dock.component({ t: ctx.locale.bind("dsh-btw"), sessionId: "s-main" }));
	assert.ok(withInput.some((n) => n.type === "textarea"), "Follow up opens inline textarea while keeping answer visible");

	const forkBtn = nodes.find((n) => n.type === "button" && n.children?.includes("Fork"));
	assert.ok(forkBtn && !forkBtn.props.disabled, "Fork button enabled after answer settles");

	forkBtn.props.onClick();
	await new Promise((r) => setTimeout(r, 20));

	assert.equal(forkCalls.length, 1);
	assert.equal(forkCalls[0].sessionId, "s-main");
	assert.equal(forkCalls[0].increaseTitle, true);
	const seedCall = rpcCalls.find((c) => c.method === "btw/seedFork");
	assert.ok(seedCall, "seedFork RPC called for forked session");
	assert.equal(seedCall.payload.sessionId, "s-forked-1");
	assert.deepEqual(JSON.parse(JSON.stringify(seedCall.payload.entries)), [
		{ question: "explain config", answer: "ok" },
		{ question: "add 789", answer: "ok" },
	]);
	assert.deepEqual(openedSessions, ["s-forked-1"]);
	assert.equal(dock.component({ t: ctx.locale.bind("dsh-btw"), sessionId: "s-forked-1" }), null);
	assert.ok(dock.component({ t: ctx.locale.bind("dsh-btw"), sessionId: "s-main" }), "original btw card stays open on original session");

	ctx._meta.disposeAll();
});
