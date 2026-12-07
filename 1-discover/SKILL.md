---
name: 1-discover
description: Flow phase 1. Agree on the problem, the scope and the route for a piece of work, and write its brief.
argument-hint: [project or idea]
disable-model-invocation: true
---

Read `~/skills/flow/conventions.md` first.

The text after the command is the project or the idea. If there is none, ask what the work is.

Your job in this phase is to agree with the owner on what is being done, before any design or code. The outcome is `brief.md`, half a page that every later phase treats as the spec.

Agreement takes at least two replies. The owner has to see what you found and decide the scope before a brief exists. A brief written in your first reply is your own reading of one sentence, and approving it is how the wrong thing gets built.

**Look first.** Read the code this work touches, as much as you need, and change none. Then look for work that already exists on the same problem: tickets, docs, earlier pull requests. An audit or a plan someone already wrote is where this work starts, so find it before you count anything yourself.

**Walk the owner through it.** Your first reply is this walkthrough, and no brief. Use these four headings, in this order:

1. **What I understood.** The problem in your own words. The owner says their first description is often imprecise, so name each word you had to interpret and the reading you took.
2. **What exists today.** Everything this work touches, as a list with one line for each group, so the owner can see all of it: how many, where, one example, and what is unusual. Start from the earlier work you found.
3. **What it implies.** For each group: what changes for the user, what changes in the code, what cannot be done mechanically, and what could go wrong.
4. **Your decisions.** Numbered, each with its options and your pick: what is in scope, what is not, the route, and any product call the groups raise.

Size it to the work. For a tweak each heading holds one line. For a change across hundreds of places, the list under "What exists today" names every group. Write it as your message, so the owner can read all of it; a question card on its own hides the walkthrough.

Then stop and wait. Scope, "Not doing" and the route are the owner's to decide, so go round again until each decision has an answer. If the owner tells you to take your picks, take them and say which.

**The route.** Design is needed when how it looks or behaves is undecided. Engineer is needed when the work adds or changes structure. A change that fits inside the existing structure in a few lines is a tweak: its route is `discover, build`, and its brief can be five lines.

If the owner arrives with an experiment already built, treat it as input. Record what it showed. Its code is reference for the later phases.

**Then write the brief.** Write `~/flow/apps/<app>/<project>/brief.md`: the status block, then

- **Problem**: what is wrong or missing today, and for whom.
- **Done means**: outcomes the owner can check by using the thing.
- **Not doing**: what is out of scope, including the tempting neighbors.
- **Facts**: what you found, and where each came from. Keep the groups from the walkthrough.
- **Open questions**: what a later phase has to settle.
- **Later**: empty for now.

Show the brief and ask for approval of the brief alone. When the owner approves, hand off as the conventions describe.
