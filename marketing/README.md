# Graphed marketing skills

Vendored from [graphed-inc/marketing-skills](https://github.com/graphed-inc/marketing-skills). `UPSTREAM` records the commit and the skill names this repo owns. `LICENSE` is the upstream MIT license, Copyright (c) 2026 Graphed Inc.

Each skill is a folder at the repository root, same as the other skills, so `npm run sync` links it. This directory holds the pin, the license, and these notes. It has no `SKILL.md`, so sync does not link it.

Refresh:

```bash
scripts/sync-marketing-skills
scripts/sync-marketing-skills <full-sha>
```

The script copies `skills/<name>/` from that commit into `<name>/` here, and replaces `LICENSE`. It does not copy `AUTHORING.md`, the upstream `README.md`, `catalog-copy.json`, `index.json`, `marketing-skills-hero.jpg`, `scaffold/`, or the `.agents`, `.claude-plugin`, and `.codex-plugin` marketplace manifests.

A skill folder already in this repo whose name is not in the `skills:` list is left as it is, and the script exits 1. That is how Peter's own skills stay put. To keep a local edit of a vendored skill, remove its name from the list, then run the script. To take upstream's copy again, put the name back and run the script.

The root `README.md` lists every vendored skill. The script exits 1 when one of them has no link there.

`.gitleaks.toml` allowlists fixture strings in this copy: DataForSEO pagination cursors in the SEO fixture JSON, and fake Slack tokens in `ai-marketing-agent/app/test.mjs`. A real GitHub token still fails the scan.
