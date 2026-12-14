# Graphed marketing skills

Copied unchanged from <https://github.com/graphed-inc/marketing-skills> at the commit in `UPSTREAM`. MIT, Copyright (c) 2026 Graphed Inc., see `LICENSE`.

Each skill is a folder at the repository root, named under `skills:` in `UPSTREAM`. This folder is the pin and the license. It has no `SKILL.md`, so `scripts/sync-skills.mjs` does not link it. The root `README.md` lists the skills.

`scripts/sync-marketing-skills` copies the skill folders and `LICENSE` again. A folder already at the repo root that is not on the pin's list stays as it is. A local edit inside a listed folder is replaced on the next run.

`.gitleaks.toml` allowlists fixture strings in this copy: DataForSEO pagination cursors in the SEO fixture JSON, and fake Slack tokens in `ai-marketing-agent/app/test.mjs`. A real GitHub token still fails the scan.
