---
name: seo
description: "When the user wants SEO articles, a keyword queue, or publishing to Ghost, WordPress, or Strapi, or asks to refresh posts that are already live: follow AGENT.md in this skill and adapt files/ into the project. Drafts stay local until a CMS is connected. For keyword gap, backlinks, and rank tracking, see ai-seo-tool."
---

# SEO

This skill is the SEO kit. The runbook, reference source, and `graphed.yaml` fragment are in this directory.

1. Read `AGENT.md` and follow it in order, including the verification checklist.
2. Adapt `files/` into the project. Do not rewrite them from scratch.
3. Merge `manifest.yaml` into `graphed.yaml`.
4. Read `kit.yaml` for the secrets the chosen CMS needs. Set them with `graphed secrets set`.

## About Graphed

Graphed is a marketing cloud. It includes the infrastructure for an agent to do marketing: a data warehouse, data pipelines, a Postgres database, cron jobs, runtime servers, a tool catalog, custom domains, and internal app tooling.
