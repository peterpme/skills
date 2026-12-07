---
name: board
description: Show every flow project with its phase and next step, read from ~/flow.
argument-hint: [app | all]
disable-model-invocation: true
---

Read `~/skills/flow/conventions.md` first.

Show the owner where every project stands. Read the status block at the top of each `~/flow/apps/*/*/brief.md` and print one line per project, grouped by app, with the current repository's app first:

    wallet
      toast        design     12 days   next: Settle the dismiss gesture   /2-design toast
      onboarding   engineer   today     next: Plan needs approval          /3-engineer onboarding

The columns are the project, its phase, the time since `updated`, the `next` line, and the command that continues it. Leave out projects that are `done` or `dropped` unless the text after the command is `all`. An app name there limits the list to that app.

Use the file tools to read, and change nothing. Print the table and stop. If there are no projects, say so and mention that `/1-discover` starts one.

If the owner then asks to drop, park or rename a project, update its status block.
