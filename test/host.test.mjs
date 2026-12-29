import test from "node:test";
import assert from "node:assert/strict";
import { apply, inject } from "../lib/index.js";

function createFakeHost(opts = {}) {
	const defaultSelection = "defaultSelection" in opts
		? opts.defaultSelection
		: { provider: "deepseek", model: "deepseek-chat" };
	const stream = opts.stream ?? (async function* () {
		yield { type: "text-delta", text: "Hello " };
		yield { type: "text-delta", text: "world" };
		yield { type: "finish", reason: { kind: "stop" } };
	});
	const sessionMap = new Map(Object.entries(opts.sessions ?? {}));
	const agentMap = new Map(Object.entries(opts.agents ?? {}));
	const fiberAc = new AbortController();

	const routes = new Map();
	const disposers = [];
	const streamCalls = [];
	const forkCalls = [];

	const services = {
		llm: {
			stream(req) {
				streamCalls.push(req);
				return stream(req);
			},
		},
		agentDefaultModel: {
			currentSelection() {
				return defaultSelection;
			},
		},
		connection: {
			fetch: {
				register(route) {
					routes.set(route.path, route);
					return () => routes.delete(route.path);
				},
			},
		},
		sessions: {
			get(id) {
				return sessionMap.get(id);
			},
		},
		agents: {
			get(id) {
				return agentMap.get(id);
			},
		},
		...(opts.subagents !== undefined ? { subagents: opts.subagents(forkCalls) } : {}),
	};

	const ctx = {
		fiber: { signal: fiberAc.signal },
		get(name) {
			return services[name];
		},
		effect(fn) {
			const d = fn();
			if (typeof d === "function") disposers.push(d);
		},
	};

	apply(ctx);

	async function post(path, body) {
		const route = routes.get(path);
		assert.ok(route, `expected route ${path} to be registered`);
		const req = new Request(`http://local${path}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: typeof body === "string" ? body : JSON.stringify(body),
		});
		return route.fetch(req);
	}

	async function rpc(method, payload) {
		const res = await post(`/api/btw/${method}`, {
			type: "client-request",
			rpcId: "rpc-1",
			payload,
		});
		assert.equal(res.status, 200);
		const body = await res.json();
		assert.equal(body.type, "server-response");
		assert.equal(body.rpcId, "rpc-1");
		return body.result;
	}

	function dispose() {
		for (const d of disposers.splice(0)) d();
	}

	return { routes, streamCalls, forkCalls, fiberAc, post, rpc, dispose };
}

async function waitForDone(host, jobId) {
	for (let i = 0; i < 50; i++) {
		const polled = await host.rpc("askPoll", { jobId });
		if (!polled.ok || polled.value.done) return polled;
		await new Promise((r) => setImmediate(r));
	}
	assert.fail(`job ${jobId} did not settle`);
}

test("registers /api/btw/{ask,askPoll,askCancel,fork} and injects sessions", () => {
	assert.deepEqual(inject, ["llm", "agentDefaultModel", "connection", "sessions"]);
	const host = createFakeHost();
	assert.deepEqual([...host.routes.keys()].sort(), [
		"/api/btw/ask",
		"/api/btw/askCancel",
		"/api/btw/askPoll",
		"/api/btw/fork",
	]);
	host.dispose();
	assert.equal(host.routes.size, 0);
});

test("rejects malformed JSON and invalid client-request envelopes with 400", async () => {
	const host = createFakeHost();
	try {
		const badJson = await host.post("/api/btw/ask", "{not-json");
		assert.equal(badJson.status, 400);

		const badShape = await host.post("/api/btw/ask", { type: "other" });
		assert.equal(badShape.status, 400);
	} finally {
		host.dispose();
	}
});

test("validates empty question and missing model", async () => {
	const host = createFakeHost({ defaultSelection: undefined });
	try {
		const empty = await host.rpc("ask", { question: "   " });
		assert.equal(empty.ok, false);
		assert.equal(empty.error.message, "btw.emptyQuestion");

		const started = await host.rpc("ask", { question: "what?" });
		assert.equal(started.ok, true);
		const polled = await waitForDone(host, started.value.jobId);
		assert.equal(polled.ok, true);
		assert.equal(polled.value.done, true);
		assert.equal(polled.value.error, "btw.noDefaultModel");
	} finally {
		host.dispose();
	}
});

test("reuses live session derived messages (incl. tool outputs), header tools, and toolHistory for KV cache", async () => {
	const sysMsg = { role: "system", content: [{ type: "text", text: "Base system prompt" }] };
	const userMsg = { role: "user", content: [{ type: "text", text: "Read package.json" }] };
	const assistantCall = {
		role: "assistant",
		content: [{ type: "tool-call", id: "tc-1", name: "read_file", arguments: "{\"path\":\"package.json\"}" }],
	};
	const toolResult = {
		role: "tool",
		toolCallId: "tc-1",
		content: [{ type: "text", text: "{\"name\":\"dsh-btw\",\"version\":\"0.0.4\"}" }],
	};
	const tools = [{ name: "read_file", description: "Read a file" }];
	const toolHistory = { tools, updates: [] };

	const host = createFakeHost({
		sessions: {
			"sess-main": {
				deriveMessages: () => [sysMsg, userMsg, assistantCall, toolResult],
				requestHeader: () => ({ config: { temperature: 0.2 }, tools }),
				toolHistory: () => toolHistory,
			},
		},
	});
	try {
		const started = await host.rpc("ask", {
			question: "what version was in package.json?",
			sessionId: "sess-main",
			selection: { provider: "opencode-go", model: "deepseek-v4.1-flash", reasoningEffort: "high" },
		});
		const polled = await waitForDone(host, started.value.jobId);
		assert.deepEqual(polled, {
			ok: true,
			value: { text: "Hello world", done: true, error: null },
		});
		assert.equal(host.streamCalls.length, 1);
		const req = host.streamCalls[0];
		assert.equal(req.provider, "opencode-go");
		assert.equal(req.model, "deepseek-v4.1-flash");
		assert.equal(req.reasoningEffort, "high");
		assert.equal(req.sessionId, "sess-main");
		assert.equal(req.temperature, 0.2);
		assert.equal(req.system, undefined);
		assert.deepEqual(req.tools, tools);
		assert.deepEqual(req.toolHistory, toolHistory);
		assert.equal(req.messages.length, 5);
		assert.deepEqual(req.messages.slice(0, 4), [sysMsg, userMsg, assistantCall, toolResult]);
		assert.equal(req.messages[4].role, "user");
		assert.match(req.messages[4].content[0].text, /what version was in package\.json\?/);
	} finally {
		host.dispose();
	}
});

test("trims dangling mid-turn assistant tool calls before tool results commit", async () => {
	const userMsg = { role: "user", content: [{ type: "text", text: "Run tests" }] };
	const settledAssistant = { role: "assistant", content: [{ type: "text", text: "Running now." }] };
	const inFlightToolCall = {
		role: "assistant",
		content: [
			{ type: "tool-call", id: "tc-1", name: "bash" },
			{ type: "tool-call", id: "tc-2", name: "read_file" },
		],
	};
	const partialToolResult = { role: "tool", toolCallId: "tc-1", content: [{ type: "text", text: "ok" }] };

	const host = createFakeHost({
		sessions: {
			"sess-busy": {
				deriveMessages: () => [userMsg, settledAssistant, inFlightToolCall, partialToolResult],
			},
		},
	});
	try {
		const started = await host.rpc("ask", { question: "status?", sessionId: "sess-busy" });
		await waitForDone(host, started.value.jobId);
		const req = host.streamCalls[0];
		assert.equal(req.messages.length, 3);
		assert.deepEqual(req.messages.slice(0, 2), [userMsg, settledAssistant]);
	} finally {
		host.dispose();
	}
});

test("routes subagent sessionId to subagent log and replays up to 20 prior /btw exchanges", async () => {
	const mainMsg = { role: "user", content: [{ type: "text", text: "Main task" }] };
	const subMsg = { role: "user", content: [{ type: "text", text: "Subagent audit" }] };
	const history = Array.from({ length: 25 }, (_, i) => ({
		question: `q${i + 1}`,
		answer: `a${i + 1}`,
	}));

	const host = createFakeHost({
		sessions: {
			"sess-main": { deriveMessages: () => [mainMsg] },
			"sess-sub-1": { deriveMessages: () => [subMsg] },
		},
	});
	try {
		const started = await host.rpc("ask", {
			question: "final q",
			sessionId: "sess-sub-1",
			history,
		});
		await waitForDone(host, started.value.jobId);
		const req = host.streamCalls[0];
		assert.equal(req.sessionId, "sess-sub-1");
		// 1 subagent prefix message + 20 * 2 history messages + 1 new question = 42
		assert.equal(req.messages.length, 42);
		assert.deepEqual(req.messages[0], subMsg);
		assert.match(req.messages[1].content[0].text, /q6$/);
		assert.equal(req.messages[2].content[0].text, "a6");
		assert.match(req.messages[39].content[0].text, /q25$/);
		assert.equal(req.messages[40].content[0].text, "a25");
		assert.match(req.messages[41].content[0].text, /final q$/);
	} finally {
		host.dispose();
	}
});

test("falls back cleanly with jobId and direct question when live session is absent or empty", async () => {
	const host = createFakeHost();
	try {
		const started = await host.rpc("ask", {
			question: "ping",
			transcript: "legacy ignored",
		});
		await waitForDone(host, started.value.jobId);
		const req = host.streamCalls[0];
		assert.equal(req.sessionId, started.value.jobId);
		assert.equal(typeof req.system, "string");
		assert.equal(req.messages.length, 1);
		assert.equal(req.messages[0].content[0].text, "ping");
	} finally {
		host.dispose();
	}
});

test("surfaces stream error finish reason with [provider/model]", async () => {
	const host = createFakeHost({
		stream: async function* () {
			yield { type: "finish", reason: { kind: "error", failure: { message: "rate limited" } } };
		},
	});
	try {
		const started = await host.rpc("ask", { question: "ping" });
		const polled = await waitForDone(host, started.value.jobId);
		assert.equal(polled.value.done, true);
		assert.equal(polled.value.error, "rate limited [deepseek/deepseek-chat]");
	} finally {
		host.dispose();
	}
});

test("askCancel and ctx.fiber.signal abort in-flight streams", async () => {
	let abortCount = 0;
	const host = createFakeHost({
		stream: async function* (req) {
			await new Promise((resolve) => {
				req.signal.addEventListener("abort", () => {
					abortCount += 1;
					resolve();
				}, { once: true });
			});
			yield { type: "aborted" };
		},
	});
	try {
		const job1 = await host.rpc("ask", { question: "slow 1" });
		const cancelled = await host.rpc("askCancel", { jobId: job1.value.jobId });
		assert.deepEqual(cancelled, { ok: true, value: { cancelled: true } });
		assert.equal(abortCount, 1);

		await host.rpc("ask", { question: "slow 2" });
		host.fiberAc.abort();
		assert.equal(abortCount, 2);
	} finally {
		host.dispose();
	}
});

test("/api/btw/fork spawns a forked background subagent and maps errors cleanly", async () => {
	const parentAgent = { id: "sess-main" };
	const host = createFakeHost({
		agents: { "sess-main": parentAgent },
		subagents: (calls) => ({
			getProvider(name) { return name === "fork" ? { name: "fork", inheritsParentContext: true } : undefined; },
			async startActivation(spec) {
				spec.signal.throwIfAborted();
				calls.push(spec);
				if (spec.label.includes("limit")) {
					const err = new Error("too many subagents");
					err.code = "ACTIVATION_LIMIT_REACHED";
					throw err;
				}
				return { name: "fork-1" };
			},
		}),
	});
	try {
		const okRes = await host.rpc("fork", {
			sessionId: "sess-main",
			question: "fix the config override",
			answer: "Update cordis.patch.yml",
			selection: { provider: "opencode-go", model: "deepseek-v4.1-flash", reasoningEffort: "high" },
		});
		assert.deepEqual(okRes, { ok: true, value: { name: "fork-1" } });
		assert.equal(host.forkCalls.length, 1);
		assert.equal(host.forkCalls[0].provider, "fork");
		assert.equal(host.forkCalls[0].parent, parentAgent);
		assert.equal(host.forkCalls[0].delivery, "parent");
		assert.deepEqual(host.forkCalls[0].agentOptions, {
			provider: "opencode-go",
			model: "deepseek-v4.1-flash",
			reasoningEffort: "high",
		});
		assert.match(host.forkCalls[0].prompt[0].text, /fix the config override/);
		assert.match(host.forkCalls[0].prompt[0].text, /Update cordis\.patch\.yml/);

		const limitRes = await host.rpc("fork", { sessionId: "sess-main", question: "hit limit", answer: "a" });
		assert.equal(limitRes.ok, false);
		assert.equal(limitRes.error.message, "btw.forkFailed|ACTIVATION_LIMIT_REACHED");

		const missingParent = await host.rpc("fork", { sessionId: "sess-unknown", question: "q", answer: "a" });
		assert.equal(missingParent.ok, false);
		assert.equal(missingParent.error.message, "btw.forkFailed|btw.forkUnavailable");
	} finally {
		host.dispose();
	}
});
