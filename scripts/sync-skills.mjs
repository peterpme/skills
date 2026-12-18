import { readdir, lstat, mkdir, readlink, rename, realpath, stat as fsStat, symlink, unlink } from "node:fs/promises";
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
// Prefer ~/skills over another full clone when the canonical checkout exists.
const canonical = join(homedir(), "skills");
if (!process.env.SKILLS_HOME && await realpath(root) !== await realpath(canonical).catch(() => null) && await lstat(canonical).catch(() => null)) {
  console.log(`Skipped sync: ${root} is not ${canonical}. Run npm run sync there.`);
  process.exit(0);
}
// Numbered Claude config directories read their own skills folders.
const claudeAccounts = (await readdir(home, { withFileTypes: true }).catch(() => []))
  .filter((entry) => entry.isDirectory() && /^\.claude\d+$/.test(entry.name))
  .map((entry) => entry.name);
// Folders each harness reads, from github.com/vercel-labs/skills docs/agents.md and each harness's own docs.
const destinations = [".agents/skills", ".claude/skills", ...claudeAccounts.map((dir) => `${dir}/skills`), ".codex/skills", ".pi/agent/skills", ".grok/skills", ".gemini/config/skills"];
// Antigravity uses .gemini/config/skills. Linking .gemini/skills as well duplicates the skills.
// Other harnesses the skills CLI knows: linked only when the harness's home folder already exists on this machine.
const optional = {
  ".config/opencode": ".config/opencode/skills",
  ".copilot": ".copilot/skills",
  ".factory": ".factory/skills",
  ".codeium/windsurf": ".codeium/windsurf/skills",
};
const instructionTargets = [".codex/AGENTS.md", ".pi/agent/AGENTS.md", ".grok/AGENTS.md", ".claude/CLAUDE.md", ".gemini/GEMINI.md"];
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
if (active.includes(optional[".config/opencode"])) instructionTargets.push(".config/opencode/AGENTS.md");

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
const sourceRoots = [...new Set([root, await realpath(root)])];
const inside = (path, dir) => path && (path === dir || path.startsWith(`${dir}/`));
async function pruneLinks(folders, owned, { danglingOnly = true } = {}) {
  for (const folder of folders) {
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isSymbolicLink()) continue;
      const path = join(folder, entry.name);
      const target = resolve(folder, await readlink(path));
      const resolved = danglingOnly ? null : await realpath(path).catch(() => null);
      if (!owned.some((dir) => inside(target, dir) || inside(resolved, dir))) continue;
      if (danglingOnly && await fsStat(path).then(() => true, () => false)) continue;
      await unlink(path);
      console.log(`Removed ${danglingOnly ? "dangling" : "legacy"} link ${path} -> ${target}`);
    }
  }
}
await pruneLinks(managed, [...sourceRoots, ...managed]);
// Remove this checkout's old Gemini links while preserving unrelated installs.
await pruneLinks([join(home, ".gemini/skills")], sourceRoots, { danglingOnly: false });

for (const destination of instructionTargets) {
  await link(join(root, "global/AGENTS.md"), destination, "file");
}
