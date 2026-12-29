/**
 * dsh-btw — host half.
 *
 * Stateless side-question surface over the `/api` channel (exact fetch routes
 * `/api/btw/*`), leaving the main session untouched.
 *
 * Model selection follows the active session's selection with fallback to the
 * host default (`agentDefaultModel`); no credentials are handled here — the
 * `llm` service owns them.
 *
 * Zero external deps: node builtins + injected services only.
 */
import { randomUUID } from "node:crypto";

export const inject = ["llm", "agentDefaultModel", "connection"];

const RPC_PREFIX = "btw/";
const RPC_METHODS = ["ask", "askPoll", "askCancel"];
const ASK_TIMEOUT_MS = 180_000;
const JOB_TTL_MS = 10 * 60_000;

/** Transcript re-cap host-side: keep the most recent ~48 KB. */
const TRANSCRIPT_MAX = 48_000;

const ASK_SYSTEM = [
	"You answer quick side questions about an ongoing coding session.",
	"The recent conversation is provided as context inside <conversation> tags; the question follows inside <question> tags.",
	"Answer directly and concisely, in the language of the question.",
	"When the answer is in the context (file paths, names, decisions), quote them exactly.",
	"When it is not, say so plainly in one line — do not invent, do not ask follow-up questions.",
	"No tool use; a few short paragraphs at most.",
].join(" ");

/** User message in the harness wire shape — content MUST be a part array. */
function userMessage(text) {
	return {
		id: randomUUID(),
		role: "user",
		content: [{ type: "text", text }],
		source: { kind: "user" },
	};
}

/**
 * Host half entry: register the btw RPC surface as exact fetch routes under
 * `/api/btw/`. (The shared `/api` channel allows a single RPC interceptor, owned
 * by API Gateway, so a second `rpc.intercept` breaks every non-btw endpoint.)
 * @param ctx - host plugin context carrying llm/agentDefaultModel/connection.
 */
export function apply(ctx) {
	const llm = ctx.get("llm");
	const defaults = ctx.get("agentDefaultModel");
	const connection = ctx.get("connection");
	if (llm === undefined || defaults === undefined || connection === undefined) return;

	// Side-question jobs: jobId -> { ac, text, done, error, created, timer }
	const jobs = new Map();

	// NOTE: the browser's serverResponseSchema validates error `code` against the
	// official RpcErrorCode vocabulary (each with a fixed `details` shape) — custom
	// codes would fail the client-side parse and mask the real message. Every btw
	// failure therefore uses `internal` (details: {}) and carries specifics in `message`.
	const ok = (value) => ({ ok: true, value });
	const err = (message) => ({ ok: false, error: { code: "internal", message, details: {} } });

	const currentSelection = () => {
		try {
			return defaults.currentSelection();
		} catch {
			return undefined;
		}
	};

	/** Prefer the model the client's open session has selected; fall back to the host default. */
	const pickSelection = (requested) => {
		const str = (v) => typeof v === "string" && v !== "";
		if (!str(requested?.provider) || !str(requested?.model)) return currentSelection();
		return {
			provider: requested.provider,
			model: requested.model,
			...(str(requested.reasoningEffort) ? { reasoningEffort: requested.reasoningEffort } : {}),
		};
	};

	const gcJobs = () => {
		const now = Date.now();
		for (const [id, job] of jobs) {
			if (job.done && now - job.created > JOB_TTL_MS) jobs.delete(id);
		}
	};

	// ── side question: stateless one-shot ─────────────────────────────

	function runAsk(jobId, question, transcript, requested, sessionId) {
		const job = jobs.get(jobId);
		if (job === undefined) return;
		const finish = (error) => {
			if (job.done) return; // first outcome wins: the abort after a timeout must not clear btw.askTimeout
			job.done = true;
			job.error = error ?? null;
			clearTimeout(job.timer);
		};
		job.timer = setTimeout(() => {
			try { job.ac.abort(); } catch { /* already settled */ }
			finish("btw.askTimeout");
		}, ASK_TIMEOUT_MS);
		let used = ""; // " [provider/model]", appended to failures so they say which model ran
		(async () => {
			try {
				const selection = pickSelection(requested);
				if (!selection?.provider || !selection?.model) {
					finish("btw.noDefaultModel");
					return;
				}
				used = ` [${selection.provider}/${selection.model}]`;
				const body = transcript === ""
					? question
					: `<conversation>\n${transcript}\n</conversation>\n\n<question>\n${question}\n</question>`;
				const opts = {
					provider: selection.provider,
					model: selection.model,
					sessionId: typeof sessionId === "string" && sessionId !== "" ? sessionId : jobId,
					system: ASK_SYSTEM,
					messages: [userMessage(body)],
					signal: job.ac.signal,
				};
				if (selection.reasoningEffort !== undefined) opts.reasoningEffort = selection.reasoningEffort;
				let failure = null;
				for await (const chunk of llm.stream(opts)) {
					if (chunk.type === "text-delta" && typeof chunk.text === "string") job.text += chunk.text;
					else if (chunk.type === "finish") {
						// a failed stream still ends in `finish`; surface its message instead of an empty answer
						if (chunk.reason?.kind === "error") failure = chunk.reason.failure?.message || "request failed";
						break;
					} else if (chunk.type === "aborted" || chunk.type === "error") break;
				}
				finish(failure === null ? null : failure + used);
			} catch (error) {
				finish((error instanceof Error ? error.message : String(error)) + used);
			}
		})();
	}

	function handleAsk(payload) {
		gcJobs();
		const question = typeof payload?.question === "string" ? payload.question.trim() : "";
		if (question === "") return err("btw.emptyQuestion");
		let transcript = typeof payload?.transcript === "string" ? payload.transcript : "";
		if (transcript.length > TRANSCRIPT_MAX) transcript = transcript.slice(transcript.length - TRANSCRIPT_MAX);
		const jobId = randomUUID();
		jobs.set(jobId, { ac: new AbortController(), text: "", done: false, error: null, created: Date.now(), timer: null });
		runAsk(jobId, question, transcript, payload?.selection, payload?.sessionId);
		return ok({ jobId });
	}

	function handleAskPoll(payload) {
		const job = jobs.get(payload?.jobId);
		if (job === undefined) return err("btw.askExpired");
		return ok({ text: job.text, done: job.done, error: job.error });
	}

	function handleAskCancel(payload) {
		const job = jobs.get(payload?.jobId);
		if (job === undefined) return ok({ cancelled: false });
		clearTimeout(job.timer);
		try { job.ac.abort(); } catch { /* already settled */ }
		job.done = true;
		return ok({ cancelled: true });
	}

	// ── one route per method ──────────────────────────────────────────

	const dispatch = async (method, payload) => {
		try {
			switch (method) {
				case "ask": return handleAsk(payload);
				case "askPoll": return handleAskPoll(payload);
				case "askCancel": return handleAskCancel(payload);
				default: return err(`unknown method: ${method}`);
			}
		} catch (error) {
			return err(error instanceof Error ? error.message : String(error));
		}
	};

	const disposeRoutes = RPC_METHODS.map((method) => connection.fetch.register({
		path: `/api/${RPC_PREFIX}${method}`,
		methods: ["POST"],
		requestBody: "buffered",
		fetch: async (request) => {
			let message;
			try { message = await request.json(); } catch { return new Response("body is not JSON", { status: 400 }); }
			if (message?.type !== "client-request" || typeof message.rpcId !== "string") {
				return new Response("invalid client-request", { status: 400 });
			}
			const result = await dispatch(method, message.payload);
			return Response.json({ type: "server-response", rpcId: message.rpcId, result });
		},
	}));

	ctx.effect(() => () => {
		for (const dispose of disposeRoutes) dispose();
		for (const [, job] of jobs) {
			clearTimeout(job.timer);
			try { job.ac.abort(); } catch { /* already settled */ }
		}
		jobs.clear();
	});
}
