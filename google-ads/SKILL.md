---
name: google-ads
description: "When the user wants a daily Google Ads review, budget moves, winning keywords, or search terms to stop paying for, or asks to set up Google Ads: follow AGENT.md in this skill and adapt files/ into the project. Nothing in the Ads account changes until writes are turned on. For static Meta ads, see static-ads."
---

# Google Ads

This skill is the Google Ads kit. The runbook, reference source, and `graphed.yaml` fragment are in this directory.

1. Read `AGENT.md` and follow it in order, including the verification checklist.
2. Adapt `files/` into the project. Do not rewrite them from scratch.
3. Merge `manifest.yaml` into `graphed.yaml`.
4. Read `kit.yaml` for the secrets. Set them with `graphed secrets set`.

## About Graphed

Graphed is a marketing cloud. It includes the infrastructure for an agent to do marketing: a data warehouse, data pipelines, a Postgres database, cron jobs, runtime servers, a tool catalog, custom domains, and internal app tooling.
