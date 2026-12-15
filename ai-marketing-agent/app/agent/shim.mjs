// Anthropic Messages API  ->  OpenAI chat completions (Graphed OpenRouter proxy).
//
// Claude Code only speaks POST /v1/messages. The Graphed proxy only passes
// /openrouter/v1/chat/completions. This server sits on 127.0.0.1 inside the
// sandbox, takes Claude Code's request, sends it on as a chat completion, and
// turns the answer back into an Anthropic message (JSON or SSE stream).
//
// Upstream is called WITHOUT streaming; to Claude Code we stream the finished
// message as SSE (with pings while we wait), which is what it expects.
import http from "node:http";

const PING_MS = 10_000;

/** claude-sonnet-5-5 / claude-sonnet-5-5-20261001 -> anthropic/claude-sonnet-5.5 */
export function mapModel(name, env = process.env) {
  const n = String(name || "");
  if (env.SHIM_MODEL_MAP) {
    try {
      const m = JSON.parse(env.SHIM_MODEL_MAP);
      if (m[n]) return m[n];
    } catch {}
  }
  if (n.includes("/")) return n;
  if (/haiku/i.test(n) && env.SMALL_MODEL) return env.SMALL_MODEL;
  const m = n.match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[.*\])?$/i);
  if (m) return `anthropic/claude-${m[1].toLowerCase()}-${m[2]}${m[3] ? "." + m[3] : ""}`;
  return env.MODEL || "anthropic/claude-sonnet-5.5";
}

function textPart(b) {
  const p = { type: "text", text: b.text ?? "" };
  if (b.cache_control) p.cache_control = { type: "ephemeral" };
  return p;
}

function imagePart(b) {
  const s = b.source || {};
  if (s.type === "base64") return { type: "image_url", image_url: { url: `data:${s.media_type};base64,${s.data}` } };
  if (s.type === "url") return { type: "image_url", image_url: { url: s.url } };
  return null;
}

function documentPart(b) {
  const s = b.source || {};
  if (s.type === "base64" && s.media_type === "application/pdf")
    return { type: "file", file: { filename: b.title || "document.pdf", file_data: `data:application/pdf;base64,${s.data}` } };
  if (s.type === "text") return { type: "text", text: s.data ?? "" };
  return null;
}

function toolResultText(content) {
  if (typeof content === "string") return { text: content, images: [] };
  const texts = [];
  const images = [];
  for (const c of content || []) {
    if (c.type === "text") texts.push(c.text);
    else if (c.type === "image") {
      const p = imagePart(c);
      if (p) images.push(p);
    }
  }
  return { text: texts.join("\n"), images };
}

/** Anthropic request body -> OpenAI chat completion body. */
export function toOpenAI(body, env = process.env) {
  const out = { model: mapModel(body.model, env), messages: [] };

  if (body.system) {
    const parts = typeof body.system === "string" ? [{ type: "text", text: body.system }] : body.system.filter((b) => b.type === "text").map(textPart);
    if (parts.length) out.messages.push({ role: "system", content: parts });
  }

  for (const m of body.messages || []) {
    const blocks = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content || [];
    if (m.role === "assistant") {
      const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
      const calls = blocks
        .filter((b) => b.type === "tool_use" || b.type === "server_tool_use")
        .map((b) => ({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
      const msg = { role: "assistant", content: text || (calls.length ? null : "") };
      if (calls.length) msg.tool_calls = calls;
      out.messages.push(msg);
      continue;
    }
    // user: tool results first (as role=tool), then the rest as one user message
    const later = [];
    for (const b of blocks) {
      if (b.type === "tool_result") {
        const { text, images } = toolResultText(b.content);
        const t = (b.is_error ? "[tool error] " : "") + (text || (images.length ? "(image attached below)" : "(no output)"));
        out.messages.push({ role: "tool", tool_call_id: b.tool_use_id, content: t });
        later.push(...images);
      }
    }
    for (const b of blocks) {
      if (b.type === "text") later.push(textPart(b));
      else if (b.type === "image") {
        const p = imagePart(b);
        if (p) later.push(p);
      } else if (b.type === "document") {
        const p = documentPart(b);
        if (p) later.push(p);
      }
    }
    if (later.length) out.messages.push({ role: "user", content: later });
  }

  const tools = (body.tools || []).filter((t) => t.input_schema && (!t.type || t.type === "custom"));
  if (tools.length) {
    out.tools = tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description || "", parameters: t.input_schema } }));
    const tc = body.tool_choice;
    if (tc?.type === "any") out.tool_choice = "required";
    else if (tc?.type === "tool") out.tool_choice = { type: "function", function: { name: tc.name } };
    else if (tc?.type === "none") out.tool_choice = "none";
    if (tc?.disable_parallel_tool_use) out.parallel_tool_calls = false;
  }
  if (body.max_tokens) out.max_tokens = body.max_tokens;
  if (body.temperature != null) out.temperature = body.temperature;
  if (body.top_p != null) out.top_p = body.top_p;
  if (body.stop_sequences?.length) out.stop = body.stop_sequences;
  out.usage = { include: true };
  return out;
}

const STOP = { stop: "end_turn", length: "max_tokens", tool_calls: "tool_use", function_call: "tool_use", content_filter: "end_turn" };

function parseArgs(s) {
  if (!s) return {};
  try {
    return JSON.parse(s);
  } catch {
    return { _raw: s };
  }
}

/** OpenAI chat completion -> Anthropic message. */
export function toAnthropic(res, requestedModel) {
  const choice = res.choices?.[0] || {};
  const msg = choice.message || {};
  const content = [];
  if (msg.content) content.push({ type: "text", text: msg.content });
  for (const c of msg.tool_calls || []) content.push({ type: "tool_use", id: c.id || `toolu_${Math.random().toString(36).slice(2)}`, name: c.function?.name, input: parseArgs(c.function?.arguments) });
  if (!content.length) content.push({ type: "text", text: "" });
  const u = res.usage || {};
  const cached = u.prompt_tokens_details?.cached_tokens || 0;
  const written = u.prompt_tokens_details?.cache_write_tokens || 0;
  let stop = STOP[choice.finish_reason] || "end_turn";
  if (content.some((b) => b.type === "tool_use") && stop !== "max_tokens") stop = "tool_use";
  return {
    id: res.id || `msg_${Date.now()}`,
    type: "message",
    role: "assistant",
    model: requestedModel,
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: {
      input_tokens: Math.max(0, (u.prompt_tokens || 0) - cached - written),
      output_tokens: u.completion_tokens || 0,
      cache_read_input_tokens: cached,
      cache_creation_input_tokens: written,
    },
    _cost: u.cost || 0,
  };
}

function sse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function streamMessage(res, m) {
  const { _cost, ...msg } = m;
  sse(res, "message_start", { type: "message_start", message: { ...msg, content: [], stop_reason: null, usage: { ...msg.usage, output_tokens: 1 } } });
  msg.content.forEach((b, i) => {
    if (b.type === "text") {
      sse(res, "content_block_start", { type: "content_block_start", index: i, content_block: { type: "text", text: "" } });
      if (b.text) sse(res, "content_block_delta", { type: "content_block_delta", index: i, delta: { type: "text_delta", text: b.text } });
    } else {
      sse(res, "content_block_start", { type: "content_block_start", index: i, content_block: { type: "tool_use", id: b.id, name: b.name, input: {} } });
      sse(res, "content_block_delta", { type: "content_block_delta", index: i, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input ?? {}) } });
    }
    sse(res, "content_block_stop", { type: "content_block_stop", index: i });
  });
  sse(res, "message_delta", { type: "message_delta", delta: { stop_reason: msg.stop_reason, stop_sequence: null }, usage: { output_tokens: msg.usage.output_tokens } });
  sse(res, "message_stop", { type: "message_stop" });
  res.end();
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}

/** Wait ms, or less when the signal aborts. */
function pause(ms, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * Start the shim. opts: { upstreamUrl, token, port=0, onUsage(usage, cost, model), log, retryMs=1500 }
 * Returns { port, close, totals, stop, settle }.
 *   stop()    no more model calls: the calls in flight are aborted, their retries end, new ones get 503
 *   settle()  resolves when no call is in flight, so `totals` is final
 * A call also ends when its client goes away (Claude Code aborts its request on cancel).
 */
export async function startShim(opts) {
  const totals = { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, errors: 0 };
  const log = opts.log || (() => {});
  const retryMs = opts.retryMs ?? 1500;
  const inflight = new Map(); // AbortController -> promise of its handler
  let stopped = false;

  async function upstream(body, signal) {
    let last;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) await pause(retryMs * 2 ** attempt, signal);
      if (signal.aborted) {
        last = { status: 499, message: "cancelled" };
        break;
      }
      try {
        const r = await fetch(opts.upstreamUrl, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${opts.token}` },
          body: JSON.stringify(body),
          signal: AbortSignal.any([signal, AbortSignal.timeout(570_000)]),
        });
        const text = await r.text();
        let j;
        try {
          j = JSON.parse(text);
        } catch {
          j = null;
        }
        if (r.ok && j && !j.error && j.choices) return j;
        last = { status: r.status, message: j?.error?.message || j?.message || text.slice(0, 500) };
        if (r.status && r.status < 500 && r.status !== 429 && r.status !== 408) break;
      } catch (e) {
        last = signal.aborted ? { status: 499, message: "cancelled" } : { status: 599, message: String(e?.message || e) };
      }
    }
    const err = new Error(last?.message || "upstream failed");
    err.status = last?.status || 502;
    throw err;
  }

  const server = http.createServer((req, res) => {
    const ac = new AbortController();
    // the client closed the connection before we answered: stop paying for this call
    res.on("close", () => {
      if (!res.writableEnded) ac.abort();
    });
    const work = handle(req, res, ac.signal)
      .catch((e) => log(`shim handler error: ${e?.message || e}`))
      .finally(() => inflight.delete(ac));
    inflight.set(ac, work);
  });

  async function handle(req, res, signal) {
    const url = new URL(req.url, "http://x");
    if (req.method === "POST" && url.pathname.endsWith("/messages/count_tokens")) {
      const raw = await readBody(req);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ input_tokens: Math.ceil(raw.length / 3.5) }));
    }
    if (req.method !== "POST" || !url.pathname.endsWith("/messages")) {
      res.writeHead(404, { "content-type": "application/json" });
      return res.end(JSON.stringify({ type: "error", error: { type: "not_found_error", message: "shim: only /v1/messages" } }));
    }
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      return res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "bad json" } }));
    }
    if (stopped) {
      res.writeHead(503, { "content-type": "application/json" });
      return res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "shim: this run was stopped" } }));
    }
    const oa = toOpenAI(body, opts.env || process.env);
    let ping;
    if (body.stream) {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      ping = setInterval(() => sse(res, "ping", { type: "ping" }), PING_MS);
    }
    try {
      const j = await upstream(oa, signal);
      const m = toAnthropic(j, body.model);
      totals.calls++;
      totals.input += m.usage.input_tokens;
      totals.output += m.usage.output_tokens;
      totals.cacheRead += m.usage.cache_read_input_tokens;
      totals.cacheWrite += m.usage.cache_creation_input_tokens;
      totals.cost += m._cost || 0;
      opts.onUsage?.(m.usage, m._cost, oa.model);
      if (body.stream) {
        clearInterval(ping);
        streamMessage(res, m);
      } else {
        const { _cost, ...msg } = m;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(msg));
      }
    } catch (e) {
      clearInterval(ping);
      if (signal.aborted) {
        if (!res.writableEnded) res.destroy();
        return;
      }
      totals.errors++;
      log(`shim upstream error ${e.status}: ${e.message}`);
      const type = e.status === 429 ? "rate_limit_error" : e.status === 401 ? "authentication_error" : e.status < 500 ? "invalid_request_error" : "api_error";
      const payload = { type: "error", error: { type, message: `Graphed proxy: ${e.message}` } };
      if (body.stream) {
        sse(res, "error", payload);
        res.end();
      } else {
        res.writeHead(e.status >= 400 && e.status < 600 ? e.status : 502, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
      }
    }
  }
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  await new Promise((r) => server.listen(opts.port || 0, "127.0.0.1", r));
  const settle = async () => {
    while (inflight.size) await Promise.allSettled([...inflight.values()]);
  };
  return {
    port: server.address().port,
    totals,
    stop: () => {
      stopped = true;
      for (const ac of inflight.keys()) ac.abort();
    },
    settle,
    close: () =>
      new Promise((r) => {
        server.close(r);
        server.closeAllConnections?.();
      }),
  };
}
