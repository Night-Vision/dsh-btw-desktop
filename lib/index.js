/**
 * dsh-btw — host half.
 *
 * Stateless side-question surface over `/api/btw/*`, leaving the main session
 * untouched. Reuses the active live session's derived messages, request header,
 * and toolHistory via `ctx.sessions.get(sessionId)` for full tool-output
 * visibility and warm KV prompt cache.
 *
 * Zero external deps: node builtins + injected services only.
 */
import { randomUUID } from "node:crypto";

export const inject = ["llm", "agentDefaultModel", "connection", "sessions"];

const RPC_PREFIX = "btw/";
const ASK_TIMEOUT_MS = 180_000;
const JOB_TTL_MS = 10 * 60_000;
const MAX_HISTORY = 20;

const ASK_SYSTEM = "Answer the user's quick side question directly and concisely in its language. No tool use; a few short paragraphs at most.";

const SIDE_QUESTION_PREFIX = [
	"[Side question — answer directly and concisely from the conversation above only.",
	"Do not call any tools, do not ask follow-up questions, and reply in the language of the question.",
	"Quote exact file paths, names, or outputs when present; if something is not in the conversation, say so in one line.]",
].join(" ");

function wireMsg(role, text) {
	return {
		id: randomUUID(),
		role,
		content: [{ type: "text", text }],
		...(role === "user" ? { source: { kind: "user" } } : {}),
	};
}

const formatSideQuestion = (q) => `${SIDE_QUESTION_PREFIX}\n\n${q}`;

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

/** Trim any trailing incomplete tool-call turn so mid-turn /btw never sends orphan tool calls. */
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
	const out = [];
	for (const item of valid.slice(-MAX_HISTORY)) {
		out.push(wireMsg("user", formatSideQuestion(item.question.trim())));
		out.push(wireMsg("assistant", item.answer.trim()));
	}
	return out;
}

export function apply(ctx) {
	const llm = ctx.get("llm");
	const defaults = ctx.get("agentDefaultModel");
	const connection = ctx.get("connection");
	const sessions = ctx.get("sessions");
	if (llm === undefined || defaults === undefined || connection === undefined) return;

	const jobs = new Map();
	const ok = (value) => ({ ok: true, value });
	const err = (message) => ({ ok: false, error: { code: "internal", message, details: {} } });

	const pickSelection = (requested) => {
		const str = (v) => typeof v === "string" && v !== "";
		if (str(requested?.provider) && str(requested?.model)) {
			return {
				provider: requested.provider,
				model: requested.model,
				...(str(requested.reasoningEffort) ? { reasoningEffort: requested.reasoningEffort } : {}),
			};
		}
		try { return defaults.currentSelection(); } catch { return undefined; }
	};

	const gcJobs = () => {
		const now = Date.now();
		for (const [id, job] of jobs) {
			if (job.done && now - job.created > JOB_TTL_MS) jobs.delete(id);
		}
	};

	const abortAllJobs = () => {
		for (const job of jobs.values()) {
			clearTimeout(job.timer);
			try { job.ac.abort(); } catch { /* already settled */ }
		}
		jobs.clear();
	};

	function runAsk(jobId, question, requested, sessionId, history) {
		const job = jobs.get(jobId);
		if (job === undefined) return;
		const finish = (error) => {
			if (job.done) return;
			job.done = true;
			job.error = error ?? null;
			clearTimeout(job.timer);
		};
		job.timer = setTimeout(() => {
			try { job.ac.abort(); } catch { /* already settled */ }
			finish("btw.askTimeout");
		}, ASK_TIMEOUT_MS);
		let used = "";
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

				const opts = prefix !== null
					? {
						...(prefix.header?.config ?? {}),
						provider: selection.provider,
						model: selection.model,
						sessionId: resolvedSessionId,
						messages: [...prefix.messages, ...historyMessages, wireMsg("user", formatSideQuestion(question))],
						...(prefix.toolHistory !== undefined ? { toolHistory: prefix.toolHistory } : {}),
						...(prefix.header?.tools !== undefined ? { tools: prefix.header.tools } : {}),
						signal: job.ac.signal,
					}
					: {
						provider: selection.provider,
						model: selection.model,
						sessionId: resolvedSessionId,
						system: ASK_SYSTEM,
						messages: [...historyMessages, wireMsg("user", question)],
						signal: job.ac.signal,
					};
				if (selection.reasoningEffort !== undefined) opts.reasoningEffort = selection.reasoningEffort;

				let failure = null;
				for await (const chunk of llm.stream(opts)) {
					if (chunk.type === "text-delta" && typeof chunk.text === "string") job.text += chunk.text;
					else if (chunk.type === "finish") {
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

	const handlers = {
		ask(payload) {
			gcJobs();
			const question = typeof payload?.question === "string" ? payload.question.trim() : "";
			if (question === "") return err("btw.emptyQuestion");
			const jobId = randomUUID();
			jobs.set(jobId, { ac: new AbortController(), text: "", done: false, error: null, created: Date.now(), timer: null });
			runAsk(jobId, question, payload?.selection, payload?.sessionId, payload?.history);
			return ok({ jobId });
		},
		askPoll(payload) {
			const job = jobs.get(payload?.jobId);
			if (job === undefined) return err("btw.askExpired");
			return ok({ text: job.text, done: job.done, error: job.error });
		},
		askCancel(payload) {
			const job = jobs.get(payload?.jobId);
			if (job === undefined) return ok({ cancelled: false });
			clearTimeout(job.timer);
			try { job.ac.abort(); } catch { /* already settled */ }
			job.done = true;
			return ok({ cancelled: true });
		},
		async fork(payload) {
			const sessionId = typeof payload?.sessionId === "string" ? payload.sessionId.trim() : "";
			const question = typeof payload?.question === "string" ? payload.question.trim() : "";
			const answer = typeof payload?.answer === "string" ? payload.answer.trim() : "";
			if (question === "") return err("btw.emptyQuestion");
			const subagents = ctx.get("subagents");
			const agents = ctx.get("agents");
			const parent = sessionId !== "" ? agents?.get?.(sessionId) : undefined;
			const provider = subagents?.getProvider?.("fork");
			if (subagents === undefined || typeof subagents.startActivation !== "function" || parent === undefined || provider === undefined) {
				return err("btw.forkFailed|btw.forkUnavailable");
			}
			const selection = pickSelection(payload?.selection);
			const agentOptions = selection?.provider && selection?.model
				? {
					provider: selection.provider,
					model: selection.model,
					...(selection.reasoningEffort !== undefined ? { reasoningEffort: selection.reasoningEffort } : {}),
				}
				: undefined;
			const promptText = [
				"Follow up on this side question with full tool access and report back concisely:",
				`Side question: ${question}`,
				...(answer !== "" ? [`Initial side-question answer:\n${answer}`] : []),
			].join("\n\n") + "\n\n";
			try {
				const signal = ctx.fiber?.signal ?? new AbortController().signal;
				const activation = await subagents.startActivation({
					provider: provider.name || "fork",
					label: `btw: ${question.slice(0, 60)}`,
					parent,
					prompt: [{ type: "text", text: promptText }],
					...(agentOptions !== undefined ? { agentOptions } : {}),
					signal,
					delivery: "parent",
				});
				return ok({ name: activation?.name ?? null });
			} catch (error) {
				const detail = error?.code || (error instanceof Error ? error.message : String(error));
				return err(`btw.forkFailed|${detail}`);
			}
		},
	};

	const disposeRoutes = Object.entries(handlers).map(([method, handle]) => connection.fetch.register({
		path: `/api/${RPC_PREFIX}${method}`,
		methods: ["POST"],
		requestBody: "buffered",
		fetch: async (request) => {
			let message;
			try { message = await request.json(); } catch { return new Response("body is not JSON", { status: 400 }); }
			if (message?.type !== "client-request" || typeof message.rpcId !== "string") {
				return new Response("invalid client-request", { status: 400 });
			}
			let result;
			try { result = await handle(message.payload); } catch (error) {
				result = err(error instanceof Error ? error.message : String(error));
			}
			return Response.json({ type: "server-response", rpcId: message.rpcId, result });
		},
	}));

	const fiberSignal = ctx.fiber?.signal;
	if (fiberSignal !== undefined) {
		if (fiberSignal.aborted) abortAllJobs();
		else fiberSignal.addEventListener("abort", abortAllJobs, { once: true });
	}

	ctx.effect(() => () => {
		fiberSignal?.removeEventListener("abort", abortAllJobs);
		for (const dispose of disposeRoutes) dispose();
		abortAllJobs();
	});
}
