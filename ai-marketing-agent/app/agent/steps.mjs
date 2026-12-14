/** Plain-English line for one tool call (shown in Slack while the agent works). No commands, no paths. */
export function summarize(name, input = {}) {
  const cut = (s, n = 120) => {
    const t = String(s ?? "").replace(/[`*_~]/g, "").replace(/\s+/g, " ").trim();
    return t.length > n ? t.slice(0, n - 1) + "…" : t;
  };
  const base = (p) => String(p || "").split("/").filter(Boolean).pop() || "a file";
  const host = (u) => {
    try {
      return new URL(u).hostname.replace(/^www\./, "");
    } catch {
      return "a web page";
    }
  };
  const tool = String(name).replace(/^mcp__[^_]+__/, "").replace(/^mcp__/, "");
  switch (name) {
    case "Bash":
      return input.description ? cut(input.description) : guessCommand(String(input.command || ""));
    case "Read":
      return `Reading ${base(input.file_path)}`;
    case "Write":
      return `Writing ${base(input.file_path)}`;
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return `Editing ${base(input.file_path || input.notebook_path)}`;
    case "Glob":
      return "Looking for files";
    case "Grep":
      return input.pattern ? `Searching files for "${cut(input.pattern, 40)}"` : "Searching files";
    case "WebFetch":
      return `Reading ${host(input.url)}`;
    case "WebSearch":
      return input.query ? `Searching the web for "${cut(input.query, 60)}"` : "Searching the web";
    case "Task":
    case "Agent":
      return input.description ? `Helper: ${cut(input.description, 80)}` : "Starting a helper";
    case "Skill":
      return `Using the ${cut(input.skill || input.command, 40)} skill`;
    case "TodoWrite": {
      const now = (input.todos || []).find((t) => t.status === "in_progress");
      return now ? cut(now.activeForm || now.content) : "Planning the steps";
    }
    case "ToolSearch":
      return "Looking for the right tool";
    default:
      return `Using ${cut(tool.replace(/[_-]+/g, " "), 50)}`;
  }
}

/** Fallback when a Bash call has no description. */
export function guessCommand(cmd) {
  const c = cmd.trim();
  const tools = c.match(/graphed\s+tools\s+run\s+([a-z0-9_-]+)/i);
  if (tools) {
    const vendor = {
      apollo: "Apollo", millionverifier: "Million Verifier", dataforseo: "DataForSEO", scrapecreators: "ScrapeCreators",
      exa: "Exa", fal: "fal", kie: "kie", serper: "Google search", getleads: "GetLeads", leadmagic: "LeadMagic",
      apify: "Apify", modal: "a cloud computer", cloro: "AI answer engines",
    }[tools[1].toLowerCase()] || tools[1];
    return `Looking things up with ${vendor}`;
  }
  if (/graphed\s+warehouse\s+(query|sql)/i.test(c)) return "Pulling data from the warehouse";
  if (/graphed\s+warehouse/i.test(c)) return "Checking what data is in the warehouse";
  if (/graphed\s+(deploy)/i.test(c)) return "Deploying an app";
  if (/graphed\s+(logs)/i.test(c)) return "Reading app logs";
  if (/graphed\s+(exec)/i.test(c)) return "Running a job in a Graphed project";
  if (/graphed\s+(storage)/i.test(c)) return "Working with stored files";
  if (/graphed\s+(projects?|accounts?)/i.test(c)) return "Checking Graphed projects";
  if (/graphed\s+docs/i.test(c)) return "Reading the Graphed docs";
  if (/\bgraphed\b/i.test(c)) return "Using Graphed";
  if (/^(curl|wget)\b/.test(c)) return "Calling a web service";
  if (/^(python3?|node|npx|tsx)\b/.test(c)) return "Running a script";
  if (/^(npm|pnpm|pip3?|apt(-get)?)\s+(i|install|add)\b/.test(c)) return "Installing software";
  if (/^(ls|find|tree|du)\b/.test(c)) return "Looking at files";
  if (/^(cat|head|tail|less|wc|jq)\b/.test(c)) return "Reading a file";
  if (/^(grep|rg)\b/.test(c)) return "Searching files";
  if (/^(mkdir|cp|mv|rm|touch|tar|unzip|zip)\b/.test(c)) return "Organizing files";
  if (/^git\b/.test(c)) return "Working with code history";
  if (/^(sleep)\b/.test(c)) return "Waiting";
  return "Working on it";
}
