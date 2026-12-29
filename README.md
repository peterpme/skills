# Personal agent skills

Seven manual-only skills for [Linked Literate Programming](https://github.com/ccheever/llp), based on v0.5.2.

- [llp-adopt](llp-adopt/SKILL.md) installs LLP in a project.
- [llp-orient](llp-orient/SKILL.md) finds the decisions governing a task.
- [llp-create](llp-create/SKILL.md) writes a new LLP document.
- [llp-maintain](llp-maintain/SKILL.md) finds drift in documents and references.
- [llp-review](llp-review/SKILL.md) records reviews of an LLP document.
- [llp-super-refine](llp-super-refine/SKILL.md) revises an LLP through independent reviews.
- [llp-ship](llp-ship/SKILL.md) implements and delivers decided work in an LLP project.

Invoke a skill explicitly, for example with `/llp-orient`.

## Install and sync

```sh
git clone https://github.com/peterpme/skills.git ~/skills
cd ~/skills
npm run sync
```

Sync links skills into Claude Code, Codex, Pi, Grok, the shared `~/.agents/skills` directory, and Antigravity via `~/.gemini/config/skills`. It also links into numbered Claude accounts and into OpenCode, Copilot, Droid, and Windsurf when their config directories exist.

Sync links [global agent instructions](global/AGENTS.md) into Claude Code, Codex, Pi, Grok, and installed OpenCode. It backs up conflicting files under `~/.local/state/personal-skills/backups/` and removes dangling links it owns.

Edits are live through the links. Run `npm run sync` after adding or removing a skill. To sync after Git merges and rewrites, run `git config --local core.hooksPath .githooks` from the checkout.

## Unlinked: Drafts

Draft skills kept here to review before linking. Sync does not link anything in `unlinked/`.

- [autoresearch](unlinked/autoresearch/SKILL.md) runs a bounded, hypothesis-driven measure-change-measure loop with a zero-dependency runner script.

## Unlinked: Kit Langton's skills

Eight skills by Kit Langton, downloaded from [skills.kitlangton.com](https://skills.kitlangton.com) on 2026-12-28 and kept here to explore. Sync does not link anything in `unlinked/`.

- [swarm](unlinked/kit-langton/swarm/SKILL.md) runs parallel cheap workers, then one strong synthesis pass.
- [api-design](unlinked/kit-langton/api-design/SKILL.md) designs or audits an API or module boundary.
- [simplify](unlinked/kit-langton/simplify/SKILL.md) removes unnecessary concepts, state, and indirection.
- [first-principles](unlinked/kit-langton/first-principles/SKILL.md) finds where an apparent limit really lives.
- [decisions](unlinked/kit-langton/decisions/SKILL.md) walks through open decisions one per message.
- [catch-up](unlinked/kit-langton/catch-up/SKILL.md) gives a short plain-English status summary.
- [pr-brief](unlinked/kit-langton/pr-brief/SKILL.md) summarizes one PR or branch on one screen.
- [effect](unlinked/kit-langton/effect/SKILL.md) guides production TypeScript with Effect v4.

## Verify changes

Run `npm ci` and `npm run check` with Node.js 24. CI runs the same commands to check syntax, manual-only skill metadata, and sync in a temporary home.
