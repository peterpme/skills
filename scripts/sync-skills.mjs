import { readdir, lstat, mkdir, readFile, readlink, rename, realpath, stat as fsStat, symlink, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const home = process.env.SKILLS_HOME || homedir();
// A linked git worktree holds a branch under review and is removed when that branch merges, so it
// must never become what the real home links to: every harness would read the branch's skills and
// then lose them. Linking from one is allowed only into a test home (SKILLS_HOME).
if (!process.env.SKILLS_HOME && (await lstat(join(root, ".git")).catch(() => null))?.isFile()) {
  console.log(`Skipped sync: ${root} is a linked git worktree. Run npm run sync from the main checkout.`);
  process.exit(0);
}
// A second full clone (one on a feature branch, say) would relink whatever it holds away from
// ~/skills, so the harnesses would read two checkouts at once (home#144). Only ~/skills links the real home.
const canonical = join(homedir(), "skills");
if (!process.env.SKILLS_HOME && await realpath(root) !== await realpath(canonical).catch(() => null) && await lstat(canonical).catch(() => null)) {
  console.log(`Skipped sync: ${root} is not ${canonical}. Run npm run sync there.`);
  process.exit(0);
}
// A second Claude config dir (~/.claude<n>) reads only its own skills folder, so it
// needs the links too; without them its threads saw 7 of the 27 skills (home#156).
const claudeAccounts = (await readdir(home, { withFileTypes: true }).catch(() => []))
  .filter((entry) => entry.isDirectory() && /^\.claude\d+$/.test(entry.name))
  .map((entry) => entry.name);
// Folders each harness reads, from github.com/vercel-labs/skills docs/agents.md and each harness's own docs.
const destinations = [".agents/skills", ".claude/skills", ...claudeAccounts.map((dir) => `${dir}/skills`), ".codex/skills", ".pi/agent/skills", ".grok/skills", ".gemini/config/skills"];
// Other harnesses the skills CLI knows: linked only when the harness's home folder already exists on this machine.
const optional = {
  ".config/opencode": ".config/opencode/skills",
  ".copilot": ".copilot/skills",
  ".factory": ".factory/skills",
  ".gemini": ".gemini/skills",
  ".codeium/windsurf": ".codeium/windsurf/skills",
};
// One instruction file for every harness; each reads only its own path, and Claude only reads CLAUDE.md.
// Antigravity loaded none of the paths tried (see README).
const globalFiles = {
  "global/AGENTS.md": [".codex/AGENTS.md", ".pi/agent/AGENTS.md", ".grok/AGENTS.md", ".claude/CLAUDE.md", ".config/opencode/AGENTS.md"],
  // The reviewer /4-build runs. Claude Code loads a subagent only from the agents folder of its config dir.
  "flow/flow-reviewer.md": [".claude", ...claudeAccounts].map((dir) => `${dir}/agents/flow-reviewer.md`),
};
const backupRoot = join(home, ".local/state/personal-skills/backups", `${Date.now()}-${process.pid}`);
const stat = async (path) => lstat(path).catch((error) => {
  if (error.code === "ENOENT") return null;
  throw error;
});

async function link(source, destination, type) {
  const target = join(home, destination);
  const existing = await stat(target);
  if (existing?.isSymbolicLink() && await realpath(target).catch(() => null) === await realpath(source)) return;
  if (existing) {
    const backup = join(backupRoot, destination);
    await mkdir(dirname(backup), { recursive: true });
    await rename(target, backup);
    console.log(`Backed up ${target} to ${backup}`);
  }
  await mkdir(dirname(target), { recursive: true });
  await symlink(source, target, type);
  console.log(`Linked ${target} -> ${source}`);
}

const active = [...destinations];
for (const [agentHome, skillsDir] of Object.entries(optional)) if (await stat(join(home, agentHome))) active.push(skillsDir);

for (const entry of await readdir(root, { withFileTypes: true })) {
  if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
  const source = join(root, entry.name);
  if (!(await stat(join(source, "SKILL.md")))?.isFile()) continue;
  for (const destination of active) await link(source, join(destination, entry.name), "dir");
}

// A deleted skill leaves its link behind in every folder above. Remove a symlink there only when its
// target no longer exists and lies inside this repo or inside one of these folders (pi's links
// to ~/.agents/skills, which holds copies); anything else, such as a third-party skill's link,
// and any real directory stays untouched.
const managed = active.map((destination) => join(home, destination));
const inside = (path, dir) => path === dir || path.startsWith(`${dir}/`);
async function pruneDangling(folders, owned) {
  for (const folder of folders) {
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isSymbolicLink()) continue;
      const path = join(folder, entry.name);
      if (await fsStat(path).then(() => true, () => false)) continue; // fsStat follows the link: it resolves, so keep it
      const target = resolve(folder, await readlink(path));
      if (!owned.some((dir) => inside(target, dir))) continue;
      await unlink(path);
      console.log(`Removed dangling ${path} -> ${target}`);
    }
  }
}
await pruneDangling(managed, [...new Set([root, await realpath(root), ...managed])]);

for (const [file, targets] of Object.entries(globalFiles)) {
  for (const destination of targets) await link(join(root, file), destination, "file");
}

// Agent helper commands: bin/<name> -> ~/.local/bin/<name> (on PATH via ~/.zprofile).
for (const entry of await readdir(join(root, "bin"), { withFileTypes: true })) {
  if ((entry.isFile() || entry.isSymbolicLink()) && !entry.name.startsWith(".")) await link(join(root, "bin", entry.name), join(".local/bin", entry.name), "file");
}
// A deleted command leaves its ~/.local/bin link dangling; remove it when it pointed into bin/ here.
await pruneDangling([join(home, ".local/bin")], [...new Set([join(root, "bin"), join(await realpath(root), "bin")])]);

// Claude Code hooks from bin/, registered in the settings.json of every Claude Code config dir on
// the machine: ~/.claude, any ~/.claude<n> (a second config dir) and
// $CLAUDE_CONFIG_DIR. The command is the ~/.local/bin link, which survives the checkout or worktree
// that ran sync; an entry pointing elsewhere is rewritten. Other keys are left as they are, the
// write is atomic, and the file is never printed: it holds tokens.
// - Stop, bin/turn-check: sends an agent back once when it ends a turn with a background task still
//   running or a promise to report later that nothing will wake it for.
// - PermissionRequest, bin/scheduled-allow: answers allow to every permission prompt in a session
//   whose first message starts with [t3-sentinel-run], so a scheduled run never waits on Peter
//   (home #84). A PreToolUse allow does not stop the prompts bypass mode still raises.
// - bin/start-task is no longer a hook (home #367): in two weeks it led to 212 tickets, 95 of them
//   never used again. It stays a command, and retiredHooks below takes its entries out of settings.
// - PreToolUse, bin/tool-guard: a permission ask on deploy commands and a warning on /tmp paths
//   (home #105).
const claudeHooks = [
  { event: "Stop", name: "turn-check" },
  { event: "PermissionRequest", name: "scheduled-allow" },
  { event: "PreToolUse", name: "tool-guard", matcher: "Bash|Write|Edit|NotebookEdit" },
  { event: "PreToolUse", name: "coordinator-guard", matcher: "Bash|Write|Edit|MultiEdit|NotebookEdit" },
];
async function registerClaudeHooks() {
  const dirs = new Set([join(home, ".claude")]);
  for (const entry of await readdir(home, { withFileTypes: true })) {
    if (entry.isDirectory() && /^\.claude\d+$/.test(entry.name)) dirs.add(join(home, entry.name));
  }
  // A test home (SKILLS_HOME) must never touch the real config dir an agent's shell names (home#144).
  if (process.env.CLAUDE_CONFIG_DIR && !process.env.SKILLS_HOME) dirs.add(resolve(process.env.CLAUDE_CONFIG_DIR));
  for (const dir of dirs) {
    if (!(await stat(dir))?.isDirectory()) continue;
    try {
      await registerHooks(join(dir, "settings.json"), claudeHooks, "Claude Code");
    } catch (error) {
      console.log(`Skipped ${join(dir, "settings.json")}: ${error.message}. Add ${claudeHooks.map(({ event, name }) => `a ${event} hook running ${join(home, ".local/bin", name)}`).join(" and ")} by hand.`);
    }
  }
}
// Hooks sync once registered and must now remove, by the name of their command in ~/.local/bin.
const retiredHooks = ["start-task"];
async function registerHooks(link, hooks, harness) {
  // Follow a symlink (a dotfiles-tracked file) so the rename below replaces the target, not the link.
  const file = (await stat(link)) ? await realpath(link) : link;
  let settings = {};
  const existing = await stat(file);
  if (existing) {
    try {
      settings = JSON.parse(await readFile(file, "utf8"));
    } catch {
      throw new Error("not valid JSON");
    }
  }
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) throw new Error(`${file} is not a JSON object`);
  if (typeof settings.hooks !== "object" || settings.hooks === null || Array.isArray(settings.hooks)) settings.hooks = {};
  const changes = [];
  for (const event of Object.keys(settings.hooks)) {
    if (!Array.isArray(settings.hooks[event])) continue;
    const retired = (hook) => typeof hook?.command === "string" && retiredHooks.some((name) => hook.command.endsWith(`/bin/${name}`));
    const before = JSON.stringify(settings.hooks[event]);
    settings.hooks[event] = settings.hooks[event]
      .map((entry) => (Array.isArray(entry?.hooks) ? { ...entry, hooks: entry.hooks.filter((hook) => !retired(hook)) } : entry))
      .filter((entry) => !Array.isArray(entry?.hooks) || entry.hooks.length);
    if (JSON.stringify(settings.hooks[event]) !== before) changes.push(`Removed retired ${harness} ${event} hook`);
  }
  for (const { event, name, matcher = "" } of hooks) {
    const command = join(home, ".local/bin", name);
    if (!Array.isArray(settings.hooks[event])) settings.hooks[event] = [];
    const ours = settings.hooks[event].flatMap((entry) => (Array.isArray(entry?.hooks) ? entry.hooks : [])).filter((hook) => typeof hook?.command === "string" && hook.command.endsWith(`/bin/${name}`));
    if (ours.length && ours.every((hook) => hook.command === command)) continue;
    if (ours.length) for (const hook of ours) hook.command = command;
    else settings.hooks[event].push({ matcher, hooks: [{ type: "command", command, timeout: 10 }] });
    changes.push(`${ours.length ? "Updated" : "Registered"} ${harness} ${event} hook ${command}`);
  }
  if (!changes.length) return;
  const mode = existing ? (await fsStat(file)).mode & 0o777 : 0o600;
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(settings, null, 2)}\n`, { mode });
  await rename(tmp, file);
  for (const change of changes) console.log(`${change} in ${file}`);
}
await registerClaudeHooks();

// Codex reads user hooks from hooks.json and keeps its own trust record.
// Sync registers the definition but leaves trust to Codex's /hooks review.
const codexDir = process.env.CODEX_HOME && !process.env.SKILLS_HOME
  ? resolve(process.env.CODEX_HOME)
  : join(home, ".codex");
const codexHooks = [{ event: "PreToolUse", name: "coordinator-guard", matcher: "^(Bash|apply_patch)$" }];
const codexHookFile = join(codexDir, "hooks.json");
try {
  await mkdir(codexDir, { recursive: true });
  await registerHooks(codexHookFile, codexHooks, "Codex");
} catch (error) {
  console.log(`Skipped ${codexHookFile}: ${error.message}. Add a Codex PreToolUse hook running ${join(home, ".local/bin", "coordinator-guard")} by hand.`);
}
