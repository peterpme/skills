// Reads one JSON line from the Codex CLI (`codex exec --json`) or the Cursor CLI (`cursor-agent --output-format
// stream-json`). Their event shapes change between versions, so this reads them loosely: every "command" string is a
// step, URLs in commands (and "url" fields) are pages read, the last message text is the answer.
// Returns null for a line that is not JSON, else { steps: [{ tool, text, error? }], urls: [], text: string | null }.
export function parseEvent(line) {
  let ev;
  try { ev = JSON.parse(line); } catch { return null; }
  const cmds = [], texts = [], urls = [];
  const walk = (o, k) => {
    if (o == null) return;
    if (typeof o === "string") {
      if (/^(command|cmd)$/.test(k)) cmds.push(o);
      else if (/^(text|message|result|last_agent_message)$/.test(k) && o.length > 1) texts.push(o);
      return;
    }
    if (Array.isArray(o)) {
      if (/^(command|cmd)$/.test(k) && o.length && o.every((x) => typeof x === "string")) cmds.push(o.join(" "));
      else o.forEach((x) => walk(x, k));
      return;
    }
    if (typeof o === "object") {
      for (const [kk, v] of Object.entries(o)) walk(v, kk);
      if (typeof o.url === "string") urls.push(o.url);
    }
  };
  walk(ev, "");
  const failed = JSON.stringify(ev).match(/"exit_code"\s*:\s*([1-9]\d*)/);
  // Codex sends item.started and item.completed for one command, Cursor tool_call started / completed: keep the end.
  const started = /started|begin/i.test(`${ev.type || ""} ${ev.subtype || ""}`);
  if (started) cmds.length = 0;
  const steps = cmds.map((c) => ({ tool: "Bash", text: c.slice(0, 300), ...(failed ? { error: `exit ${failed[1]}` } : {}) }));
  for (const c of cmds) for (const u of c.match(/https?:\/\/[^\s'"|)]+/g) || []) urls.push(u);
  return { steps, urls, text: texts.length ? texts[texts.length - 1] : null };
}
