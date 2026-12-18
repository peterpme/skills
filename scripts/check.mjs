import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const root = fileURLToPath(new URL("..", import.meta.url));
const skills = readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
  .map(({ name }) => name)
  .filter((name) => existsSync(join(root, name, "SKILL.md")))
  .sort();
assert(skills.length > 0, "No skills found");

for (const name of skills) {
  const file = join(root, name, "SKILL.md");
  const markdown = readFileSync(file, "utf8");
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown);
  assert(frontmatter, `${file} needs YAML frontmatter`);
  const metadata = parse(frontmatter[1]);
  assert.equal(metadata?.name, name, `${file} must name its skill directory`);
  assert(typeof metadata.description === "string" && metadata.description.trim(), `${file} needs a description`);
  assert.equal(metadata["disable-model-invocation"], true, `${file} must disable model invocation`);

  const policy = join(root, name, "agents/openai.yaml");
  assert.equal(parse(readFileSync(policy, "utf8"))?.policy?.allow_implicit_invocation, false, `${policy} must disable implicit invocation`);
}
console.log(`Validated frontmatter and invocation policy for ${skills.length} skills`);

const home = realpathSync(mkdtempSync(join(tmpdir(), "personal-skills-check-")));
const destinations = [".claude/skills", ".codex/skills", ".agents/skills", ".pi/agent/skills", ".grok/skills", ".gemini/config/skills"];
const legacy = ".gemini/skills";
const openCode = ".config/opencode";
const sync = () => execFileSync(process.execPath, [join(root, "scripts/sync-skills.mjs")], {
  env: { ...process.env, SKILLS_HOME: home },
  encoding: "utf8",
});

try {
  for (const dir of [".agents/skills", legacy, "third-party"]) mkdirSync(join(home, dir), { recursive: true });
  const missing = join(root, ".missing-sync-fixture");
  symlinkSync(missing, join(home, ".agents/skills/stale"), "dir");
  symlinkSync(missing, join(home, legacy, "stale"), "dir");
  symlinkSync(join(root, skills[0]), join(home, legacy, skills[0]), "dir");
  symlinkSync(join(home, "third-party"), join(home, legacy, "third-party"), "dir");

  sync();
  assert(!existsSync(join(home, openCode)), "Sync created an optional harness configuration");
  assert.equal(sync(), "", "Rerunning sync changed the isolated home");
  mkdirSync(join(home, openCode), { recursive: true });
  sync();
  assert.equal(sync(), "", "Rerunning sync changed the isolated home with OpenCode installed");

  for (const dir of [...destinations, `${openCode}/skills`]) {
    assert.deepEqual(readdirSync(join(home, dir)).sort(), skills, `Unexpected entries in ${dir}`);
    for (const name of skills) {
      assert.equal(realpathSync(join(home, dir, name)), realpathSync(join(root, name)));
    }
  }
  assert.deepEqual(readdirSync(join(home, legacy)), ["third-party"], "Unexpected links in the legacy Gemini folder");
  assert.equal(realpathSync(join(home, legacy, "third-party")), join(home, "third-party"));

  for (const file of [".claude/CLAUDE.md", ".codex/AGENTS.md", ".pi/agent/AGENTS.md", ".grok/AGENTS.md", ".gemini/GEMINI.md", `${openCode}/AGENTS.md`]) {
    assert.equal(realpathSync(join(home, file)), realpathSync(join(root, "global/AGENTS.md")));
  }
  console.log("Validated isolated sync, idempotence, and legacy link cleanup");
} finally {
  rmSync(home, { recursive: true, force: true });
}
