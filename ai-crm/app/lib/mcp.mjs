// MCP server (JSON-RPC over POST /mcp, plain JSON replies, no sessions) and REST (/v1/<action>).
// Both run the same action catalog as the web UI. Auth = a crm_ token from Settings → Agent access.
import { agentActions, act, tokenFor } from "./actions.mjs";

const PROTOCOL = "2025-06-18";
const toolDefs = (scope) => agentActions().filter((a) => !a.write || scope === "write").map((a) => ({ name: a.name, description: a.description,
  inputSchema: { type: "object", properties: a.input || {}, ...(a.required ? { required: a.required } : {}) }, annotations: { readOnlyHint: !a.write } }));

export async function mcp(req, body) {
  const token = await tokenFor(req.headers.authorization);
  if (!token) return { status: 401, headers: { "www-authenticate": 'Bearer realm="ai-crm"' }, json: { jsonrpc: "2.0", id: body?.id ?? null, error: { code: -32001, message: "Missing or wrong token. Make one in Settings → Agent access." } } };
  const ctx = { by: `agent:${token.name}`, token, member: null };
  const one = async (m) => {
    const reply = (result) => ({ jsonrpc: "2.0", id: m.id, result });
    const err = (code, message) => ({ jsonrpc: "2.0", id: m.id ?? null, error: { code, message } });
    if (!m || m.jsonrpc !== "2.0" || typeof m.method !== "string") return err(-32600, "Invalid request");
    if (m.id === undefined) return null; // notification
    if (m.method === "initialize") return reply({ protocolVersion: PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: "ai-crm", version: "1.0.0" },
      instructions: "A CRM that keeps itself up to date from mail, calendar and meeting notes. Start with status or get_brief. search → get_context for one account. Every field has proof (get_record). Writes are logged and can be undone (list_runs, undo_run). Give `proof` when you update a record." });
    if (m.method === "ping") return reply({});
    if (m.method === "tools/list") return reply({ tools: toolDefs(token.scope) });
    if (m.method === "tools/call") {
      try {
        const out = await act(m.params?.name, m.params?.arguments || {}, ctx);
        return reply({ content: [{ type: "text", text: typeof out === "string" ? out : JSON.stringify(out, null, 1).slice(0, 200_000) }] });
      } catch (e) { return reply({ isError: true, content: [{ type: "text", text: String(e.message || e) }] }); }
    }
    return err(-32601, `Unknown method ${m.method}`);
  };
  if (Array.isArray(body)) { const out = (await Promise.all(body.map(one))).filter(Boolean); return out.length ? { status: 200, json: out } : { status: 202, json: null }; }
  const out = await one(body);
  return out ? { status: 200, json: out } : { status: 202, json: null };
}
export async function rest(req, name, args) {
  const token = await tokenFor(req.headers.authorization);
  if (!token) return { status: 401, json: { error: "Missing or wrong token. Send it as: Authorization: Bearer crm_…" } };
  if (!name) return { status: 200, json: { actions: toolDefs(token.scope).map((t) => ({ name: t.name, description: t.description, input: t.inputSchema.properties, write: !t.annotations.readOnlyHint })) } };
  try { return { status: 200, json: await act(name, args, { by: `agent:${token.name}`, token, member: null }) }; }
  catch (e) { return { status: Number(e.code) >= 400 && Number(e.code) < 600 ? Number(e.code) : 500, json: { error: String(e.message || e) } }; }
}
