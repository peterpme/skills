// OpenAI Responses API  ->  chat completions (Graphed OpenRouter proxy), for the Codex CLI.
//
// Codex (0.17x) only speaks POST /v1/responses; the Graphed proxy only passes /chat/completions. This server sits
// on 127.0.0.1 inside the sandbox, turns the Responses request into a chat completion (messages + function tools),
// and streams the answer back as Responses SSE events (response.created → output_item.done … → response.completed).
// The Graphed token stays in this process; Codex gets a dummy key.
import http from "node:http";
import { randomUUID } from "node:crypto";

const id = (p) => `${p}_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
const textOf = (content) => (typeof content === "string" ? content : (content || []).map((c) => c.text || c.output_text || "").join(""));
const outputText = (o) => (typeof o === "string" ? o : o && typeof o === "object" ? (o.content != null ? textOf(o.content) : JSON.stringify(o)) : String(o ?? ""));

// Responses request -> chat completions body. Custom (free-form) tools become functions with one "input" string.
export function toChat(body, model) {
  const messages = [];
  if (body.instructions) messages.push({ role: "system", content: String(body.instructions) });
  const custom = new Set();
  const tools = [];
  for (const t of body.tools || []) {
    if (t.type === "function") tools.push({ type: "function", function: { name: t.name, description: t.description || "", parameters: t.parameters || { type: "object", properties: {} } } });
    else if (t.type === "custom") { custom.add(t.name); tools.push({ type: "function", function: { name: t.name, description: `${t.description || ""}\nPut the whole tool input in the "input" string.`, parameters: { type: "object", properties: { input: { type: "string" } }, required: ["input"] } } }); }
  }
  let pending = null; // assistant tool calls are grouped into one assistant message
  const flush = () => { if (pending) { messages.push(pending); pending = null; } };
  const input = typeof body.input === "string" ? [{ type: "message", role: "user", content: body.input }] : body.input || [];
  for (const it of input) {
    const type = it.type || (it.role ? "message" : "");
    if (type === "message") {
      flush();
      const role = it.role === "developer" ? "system" : it.role === "assistant" ? "assistant" : it.role === "system" ? "system" : "user";
      messages.push({ role, content: textOf(it.content) });
    } else if (type === "function_call" || type === "custom_tool_call") {
      pending = pending || { role: "assistant", content: null, tool_calls: [] };
      pending.tool_calls.push({ id: it.call_id, type: "function", function: { name: it.name, arguments: type === "custom_tool_call" ? JSON.stringify({ input: it.input || "" }) : it.arguments || "{}" } });
    } else if (type === "function_call_output" || type === "custom_tool_call_output") {
      flush();
      messages.push({ role: "tool", tool_call_id: it.call_id, content: outputText(it.output) });
    }
    // reasoning and other items are dropped: chat models do not take them back.
  }
  flush();
  const out = { model: model || body.model, messages, ...(tools.length ? { tools, tool_choice: "auto" } : {}) };
  if (body.max_output_tokens) out.max_tokens = body.max_output_tokens;
  return { body: out, custom };
}

// chat completion -> Responses output items
export function toItems(res, custom) {
  const msg = (res.choices && res.choices[0] && res.choices[0].message) || {};
  const items = [];
  if (msg.content) items.push({ type: "message", id: id("msg"), role: "assistant", status: "completed", content: [{ type: "output_text", text: String(msg.content), annotations: [] }] });
  for (const tc of msg.tool_calls || []) {
    const name = tc.function && tc.function.name;
    const args = (tc.function && tc.function.arguments) || "{}";
    if (custom.has(name)) { let input = ""; try { input = JSON.parse(args).input || ""; } catch { input = args; } items.push({ type: "custom_tool_call", id: id("ctc"), call_id: tc.id || id("call"), name, input, status: "completed" }); }
    else items.push({ type: "function_call", id: id("fc"), call_id: tc.id || id("call"), name, arguments: args, status: "completed" });
  }
  return items;
}

export async function startResponsesShim({ upstreamUrl, token, model, log = () => {} }) {
  const totals = { calls: 0, cost: 0, errors: 0 };
  const server = http.createServer(async (req, res) => {
    if (req.method !== "POST" || !/\/responses$/.test(req.url.split("?")[0])) { res.writeHead(404); return res.end(); }
    let raw = ""; for await (const c of req) raw += c;
    let body; try { body = JSON.parse(raw); } catch { res.writeHead(400); return res.end(); }
    const { body: chat, custom } = toChat(body, model);
    const rid = id("resp");
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
    const stream = body.stream !== false;
    if (stream) { res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" }); send("response.created", { response: { id: rid, object: "response", status: "in_progress", output: [] } }); }
    const ping = stream ? setInterval(() => res.write(": ping\n\n"), 10000) : null;
    try {
      let j = null, last = "";
      for (let attempt = 0; attempt < 3 && !j; attempt++) {
        const r = await fetch(upstreamUrl, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(chat), signal: AbortSignal.timeout(570_000) });
        const t = await r.text();
        try { const x = JSON.parse(t); if (r.ok && x.choices) j = x; else last = `${r.status} ${t.slice(0, 300)}`; } catch { last = `${r.status} ${t.slice(0, 300)}`; }
        if (!j && r.status < 500 && r.status !== 429) break;
        if (!j) await new Promise((ok) => setTimeout(ok, 1500 * (attempt + 1)));
      }
      if (!j) throw new Error(last || "upstream failed");
      totals.calls++; totals.cost += (j.usage && j.usage.cost) || 0;
      const items = toItems(j, custom);
      const usage = { input_tokens: (j.usage && j.usage.prompt_tokens) || 0, output_tokens: (j.usage && j.usage.completion_tokens) || 0, total_tokens: (j.usage && j.usage.total_tokens) || 0 };
      const response = { id: rid, object: "response", status: "completed", model: chat.model, output: items, usage };
      if (!stream) { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(response)); }
      items.forEach((it, i) => {
        send("response.output_item.added", { output_index: i, item: it });
        if (it.type === "message") send("response.output_text.delta", { output_index: i, item_id: it.id, content_index: 0, delta: it.content[0].text });
        send("response.output_item.done", { output_index: i, item: it });
      });
      send("response.completed", { response });
      res.end();
    } catch (e) {
      totals.errors++; log("responses shim:", e.message);
      if (stream) { send("response.failed", { response: { id: rid, status: "failed", error: { code: "upstream_error", message: String(e.message).slice(0, 500) } } }); res.end(); }
      else { res.writeHead(502, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { message: e.message } })); }
    } finally { if (ping) clearInterval(ping); }
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return { port: server.address().port, totals, stop: () => server.close() };
}
