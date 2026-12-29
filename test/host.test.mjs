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
	const routes = new Map();
	const disposers = [];
	const streamCalls = [];

	const services = {
		llm: {
			stream(opts) {
				streamCalls.push(opts);
				return stream(opts);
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
	};

	const ctx = {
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

	return { routes, streamCalls, post, rpc, dispose };
}

test("registers only /api/btw/{ask,askPoll,askCancel} and drops Temporary Chat services", () => {
	assert.deepEqual(inject, ["llm", "agentDefaultModel", "connection"]);
	const host = createFakeHost();
	assert.deepEqual([...host.routes.keys()].sort(), [
		"/api/btw/ask",
		"/api/btw/askCancel",
		"/api/btw/askPoll",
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

async function waitForDone(host, jobId) {
	for (let i = 0; i < 50; i++) {
		const polled = await host.rpc("askPoll", { jobId });
		if (!polled.ok || polled.value.done) return polled;
		await new Promise((r) => setImmediate(r));
	}
	assert.fail(`job ${jobId} did not settle`);
}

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

test("streams deltas via askPoll, forwards sessionId, and respects session model override", async () => {
	const host = createFakeHost();
	try {
		const started = await host.rpc("ask", {
			question: "what config?",
			transcript: "User: edit cordis.yml",
			sessionId: "sess-abc-123",
			selection: { provider: "custom", model: "dsv4.1", reasoningEffort: "high" },
		});
		assert.equal(started.ok, true);

		const polled = await waitForDone(host, started.value.jobId);
		assert.deepEqual(polled, {
			ok: true,
			value: { text: "Hello world", done: true, error: null },
		});
		assert.equal(host.streamCalls.length, 1);
		assert.equal(host.streamCalls[0].provider, "custom");
		assert.equal(host.streamCalls[0].model, "dsv4.1");
		assert.equal(host.streamCalls[0].reasoningEffort, "high");
		assert.equal(host.streamCalls[0].sessionId, "sess-abc-123");
	} finally {
		host.dispose();
	}
});

test("falls back to jobId for llm.stream sessionId when sessionId is omitted", async () => {
	const host = createFakeHost();
	try {
		const started = await host.rpc("ask", { question: "ping" });
		await waitForDone(host, started.value.jobId);
		assert.equal(host.streamCalls.length, 1);
		assert.equal(host.streamCalls[0].sessionId, started.value.jobId);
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

test("askCancel aborts in-flight stream and marks job done", async () => {
	let aborted = false;
	const host = createFakeHost({
		stream: async function* (opts) {
			await new Promise((resolve) => {
				opts.signal.addEventListener("abort", () => {
					aborted = true;
					resolve();
				}, { once: true });
			});
			yield { type: "aborted" };
		},
	});
	try {
		const started = await host.rpc("ask", { question: "slow" });
		const cancelled = await host.rpc("askCancel", { jobId: started.value.jobId });
		assert.deepEqual(cancelled, { ok: true, value: { cancelled: true } });
		assert.equal(aborted, true);
	} finally {
		host.dispose();
	}
});
