/**
 * dsh-btw — host half.
 *
 * Stateless side-question surface over the `/api` channel (exact fetch routes
 * `/api/btw/*`), leaving the main session untouched.
 *
 * When a live session is available via `ctx.sessions.get(sessionId)` (main
 * session or subagent transcript), `/btw` reuses its exact derived message
 * prefix (`session.deriveMessages()`), request header (`session.requestHeader()`),
 * and tool history (`session.toolHistory()`) so the model sees tool outputs and
 * read files while preserving the provider's warm KV prompt cache. Falls back to
 * client-supplied plain-text transcript only when no live session prefix exists.
 *
 * Zero external deps: node builtins + injected services only.
 */
import { randomUUID } from "node:crypto";

export const inject = ["llm", "agentDefaultModel", "connection", "sessions"];

const RPC_PREFIX = "btw/";
const RPC_METHODS = ["ask", "askPoll", "askCancel"];
const ASK_TIMEOUT_MS = 180_000;
const JOB_TTL_MS = 10 * 60_000;
const MAX_HISTORY = 20;

/** Fallback transcript re-cap host-side when no live session prefix exists. */
const TRANSCRIPT_MAX = 48_000;

const ASK_SYSTEM = [
	"You answer quick side questions about an ongoing coding session.",
	"The recent conversation is provided as context inside <conversation> tags; the question follows inside <question> tags.",
	"Answer directly and concisely, in the language of the question.",
	"When the answer is in the context (file paths, names, decisions), quote them exactly.",
	"When it is not, say so plainly in one line — do not invent, do not ask follow-up questions.",
	"No tool use; a few short paragraphs at most.",
].join(" ");

const SIDE_QUESTION_PREFIX = [
	"[Side question — answer directly and concisely from the conversation above only.",
	"Do not call any tools, do not ask follow-up questions, and reply in the language of the question.",
	"Quote exact file paths, names, or outputs when present; if something is not in the conversation, say so in one line.]",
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

/** Assistant message in the harness wire shape for prior /btw exchange replay. */
function assistantMessage(text) {
	return {
		id: randomUUID(),
		role: "assistant",
		content: [{ type: "text", text }],
	};
}

function formatSideQuestion(question) {
	return `${SIDE_QUESTION_PREFIX}\n\n${question}`;
}

/** Extract tool-call IDs from an assistant message across DSH/OpenAI/Anthropic shapes. */
function toolCallIdsOf(message) {
	if (message?.role !== "assistant") return [];
	const ids = [];
	if (Array.isArray(message.content)) {
		for (const part of message.content) {
			if (part !== null && typeof part === "object" && (part.type === "tool-call" || part.type === "tool_use")) {
				ids.push(part.id ?? part.toolCallId ?? part.callId ?? "");
			}
		}
	}
	if (Array.isArray(message.tool_calls)) {
		for (const tc of message.tool_calls) ids.push(tc?.id ?? "");
	}
	return ids;
}

/**
 * Trim any trailing incomplete tool-call turn (e.g. when the main agent is mid-tool-execution
 * and not all tool results have been appended yet) so providers do not reject orphan tool calls.
 */
function trimToSafeBoundary(messages) {
	const out = messages.slice();
	while (out.length > 0) {
		let idx = out.length - 1;
		let trailingToolResults = 0;
		while (idx >= 0 && out[idx]?.role === "tool") {
			trailingToolResults += 1;
			idx -= 1;
		}
		if (idx < 0) break;
		const callIds = toolCallIdsOf(out[idx]);
		if (callIds.length > 0 && trailingToolResults < callIds.length) {
			out.length = idx;
			continue;
		}
		break;
	}
	return out;
}

/** Read a live session's derived prefix, header, and toolHistory without mutating it. */
function readSessionPrefix(sessions, sessionId) {
	if (sessions === undefined || typeof sessionId !== "string" || sessionId === "") return null;
	const session = typeof sessions.get === "function" ? sessions.get(sessionId) : undefined;
	if (session === undefined || typeof session.deriveMessages !== "function") return null;
	const derived = session.deriveMessages();
	if (!Array.isArray(derived) || derived.length === 0) return null;
	const messages = trimToSafeBoundary(derived);
	if (messages.length === 0) return null;
	const header = typeof session.requestHeader === "function" ? session.requestHeader() : undefined;
	let toolHistory;
	if (typeof session.toolHistory === "function") {
		try { toolHistory = session.toolHistory(); } catch { /* unregistered state in minimal hosts */ }
	}
	return { messages, header, toolHistory };
}

/** Convert up to the 20 most recent prior /btw exchanges into trailing user/assistant turns. */
function buildHistoryMessages(history) {
	if (!Array.isArray(history) || history.length === 0) return [];
	const valid = history.filter((item) =>
		item !== null && typeof item === "object"
		&& typeof item.question === "string" && item.question.trim() !== ""
		&& typeof item.answer === "string" && item.answer.trim() !== "",
	);
	const recent = valid.length > MAX_HISTORY ? valid.slice(-MAX_HISTORY) : valid;
	const out = [];
	for (const item of recent) {
		out.push(userMessage(formatSideQuestion(item.question.trim())));
		out.push(assistantMessage(item.answer.trim()));
	}
	return out;
}

/**
 * Host half entry: register the btw RPC surface as exact fetch routes under
 * `/api/btw/`. (The shared `/api` channel allows a single RPC interceptor, owned
 * by API Gateway, so a second `rpc.intercept` breaks every non-btw endpoint.)
 * @param ctx - host plugin context carrying llm/agentDefaultModel/connection/sessions.
 */
export function apply(ctx) {
	const llm = ctx.get("llm");
	const defaults = ctx.get("agentDefaultModel");
	const connection = ctx.get("connection");
	const sessions = ctx.get("sessions");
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

	const abortAllJobs = () => {
		for (const [, job] of jobs) {
			clearTimeout(job.timer);
			try { job.ac.abort(); } catch { /* already settled */ }
		}
		jobs.clear();
	};

	// ── side question: stateless one-shot ─────────────────────────────

	function runAsk(jobId, question, transcript, requested, sessionId, history) {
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
				const resolvedSessionId = typeof sessionId === "string" && sessionId !== "" ? sessionId : jobId;
				const historyMessages = buildHistoryMessages(history);
				const prefix = readSessionPrefix(sessions, sessionId);

				let opts;
				if (prefix !== null) {
					opts = {
						...(prefix.header?.config ?? {}),
						provider: selection.provider,
						model: selection.model,
						sessionId: resolvedSessionId,
						messages: [...prefix.messages, ...historyMessages, userMessage(formatSideQuestion(question))],
						...(prefix.toolHistory !== undefined ? { toolHistory: prefix.toolHistory } : {}),
						...(prefix.header?.tools !== undefined ? { tools: prefix.header.tools } : {}),
						signal: job.ac.signal,
					};
				} else {
					const body = transcript === ""
						? question
						: `<conversation>\n${transcript}\n</conversation>\n\n<question>\n${question}\n</question>`;
					opts = {
						provider: selection.provider,
						model: selection.model,
						sessionId: resolvedSessionId,
						system: ASK_SYSTEM,
						messages: [...historyMessages, userMessage(body)],
						signal: job.ac.signal,
					};
				}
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
		runAsk(jobId, question, transcript, payload?.selection, payload?.sessionId, payload?.history);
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

	const fiberSignal = ctx.fiber?.signal;
	const onFiberAbort = () => abortAllJobs();
	if (fiberSignal !== undefined) {
		if (fiberSignal.aborted) abortAllJobs();
		else fiberSignal.addEventListener("abort", onFiberAbort, { once: true });
	}

	ctx.effect(() => () => {
		if (fiberSignal !== undefined) fiberSignal.removeEventListener("abort", onFiberAbort);
		for (const dispose of disposeRoutes) dispose();
		abortAllJobs();
	});
}
