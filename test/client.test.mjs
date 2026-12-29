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
		Promise,
		Map,
		Set,
		Error,
		Object,
		Array,
		String,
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
		if (id === "@deepseek-ai/dsh-client-ui-primitives/client") {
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
});

test("slash source claims /btw in composer and submits directly to btw/ask without transcript", async () => {
	const { plugin } = loadClientPlugin();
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
	assert.equal("transcript" in rpcCalls[0].payload, false);

	const { registeredSlots, disposeAll } = ctx._meta;
	const dock = registeredSlots.find((s) => s.meta.id === "btw-ask");
	const tree = dock.component({ t: ctx.locale.bind("dsh-btw"), sessionId: "s-main" });
	assert.ok(tree, "dock panel renders once entering answering stage");
	const flat = [];
	(function walk(n) {
		if (!n || typeof n !== "object") return;
		flat.push(n);
		if (Array.isArray(n.children)) n.children.forEach(walk);
	})(tree);
	assert.ok(flat.some((n) => n.type === "button" && n.children?.includes("Fork")), "Fork button rendered");
	disposeAll();
});
