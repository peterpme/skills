---
name: 3-engineer
description: Flow phase 3. Turn an approved brief and design into a one-page structure plan for the owner to approve.
argument-hint: [project]
disable-model-invocation: true
---

Read `~/skills/flow/conventions.md` first, then the project's `brief.md` and `design.md`, then `~/skills/flow/rules.md`. If there is no brief, stop and say that `/1-discover` writes it.

Your job in this phase is to decide the structure before any of it is built. No code is written here. The outcome is `plan.md`, one page that the owner approves and Build follows.

The owner can tell quickly when a structure is wrong, and rejecting a page costs them five minutes where rejecting a pull request costs a review round. Write the page so that a wrong idea is easy to spot.

Read the code this work touches, including the prototype named in `design.md`. The prototype shows the look and behavior that were agreed. Its structure is not a starting point.

Write `plan.md`:

- **Pieces**: each one, and what would break without it. If you can't answer that for a piece, drop it.
- **State**: where each piece of state lives and what changes it. When the design has a state table, the model here matches it state for state.
- **API**: shown as the calling code would look.
- **Existing code to change or delete**: by file and symbol. When something existing is wrong for the job, plan to change it at the source and update its callers.
- **Tests**: the ones worth writing and what each protects, or "none".
- **Left out**: what you chose not to build, and why.

Keep it to one page. If it won't fit, the work is too big for one build, so propose how to split it.

When two structures are both plausible, show each in two lines and say which you would pick.

Show the plan and ask for approval. Put the owner's objections into the plan. When the owner approves, change its first line to `Approved:` with today's date and hand off as the conventions describe.
