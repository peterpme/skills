---
name: 2-design
description: Flow phase 2. Decide how a feature looks and behaves by prototyping it in the app's sandbox, and record the result.
argument-hint: [project]
disable-model-invocation: true
---

Read `~/skills/flow/conventions.md` first, then the project's `brief.md` and the app's `app.md`. If there is no brief, stop and say that `/1-discover` writes it.

Your job in this phase is to get the look and behavior decided by letting the owner see and touch it. The loop has to be fast, because the owner decides by reacting. The outcome is a prototype the owner can tap, and `design.md`.

**Work in the sandbox.** The sandbox is a screen in the app that shows only the thing being designed, with fake data, and opens without login or a backend. `app.md` says where it is. If the app has none, propose the smallest way to add one, build it once the owner agrees, and record in `app.md` how to open it.

**Start from what exists.** Ask what there is to go on: a Figma file, a screenshot, another app, or nothing. With nothing, show two or three clearly different directions before polishing any of them. Static mockups are enough for that step, and the built-in `/design` canvas can draw them where it is available.

**Keep it cheap to change.** This code is a prototype and Build will not keep its structure, so skip architecture and tests, hardcode the data, and use as few files as you can. Put colors, spacing, durations and easing in named constants at the top of the file so the owner can change a number by hand. When the owner asks for a small change, make that change and reply in a line.

**Cover every state.** Keep a table of each state the user can see, what is shown in it, and what moves it to the next. For anything asynchronous, make each state reachable in the sandbox with one tap, including the failures.

If two attempts at the same request miss, say so and suggest a stronger model for that step.

Keep the prototype on its own branch and leave production code paths alone, apart from the sandbox entry.

Write `design.md` as decisions are made:

- **Decisions**: what was settled, with the values.
- **States**: the table.
- **Tried and dropped**: what was rejected and why, so that no later session brings it back.
- **Prototype**: the branch, the files and how to open it.
- **Open questions**: what Engineer or Build has to settle.

When the owner says it is right, hand off as the conventions describe.
