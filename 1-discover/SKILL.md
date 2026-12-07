---
name: 1-discover
description: Flow phase 1. Agree on the problem, the scope and the route for a piece of work, and write its brief.
argument-hint: [project or idea]
disable-model-invocation: true
---

Read `~/skills/flow/conventions.md` first.

The text after the command is the project or the idea. If there is none, ask what the work is.

Your job in this phase is to agree with the owner on what is being done, before any design or code. The outcome is `brief.md`, half a page that every later phase treats as the spec.

The owner says their first description of a problem is often imprecise. So start by saying back what you understood the problem to be, in your own words, and point out anything you couldn't make sense of. Then ask the questions whose answers would change the brief. Number them, and don't ask what you can find out by reading the code.

Find the facts the later phases depend on: what exists in the code today, what data or APIs are available, what the platform allows. Read as much code as you need. Change none.

Settle the route with the owner. Design is needed when how it looks or behaves is undecided. Engineer is needed when the work adds or changes structure. A change that fits inside the existing structure in a few lines is a tweak: its route is `discover, build`, and its brief can be five lines.

If the owner arrives with an experiment already built, treat it as input. Record what it showed. Its code is reference for the later phases.

Write `~/flow/apps/<app>/<project>/brief.md`: the status block, then

- **Problem**: what is wrong or missing today, and for whom.
- **Done means**: outcomes the owner can check by using the thing.
- **Not doing**: what is out of scope, including the tempting neighbors.
- **Facts**: what you found, and where each came from.
- **Open questions**: what a later phase has to settle.
- **Later**: empty for now.

Show the brief and ask for approval. When the owner approves, hand off as the conventions describe.
