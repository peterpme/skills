---
name: 4-build
description: Flow phase 4. Build a project exactly as its brief, design and plan say, have it reviewed, and prepare it for the owner.
argument-hint: [project]
disable-model-invocation: true
---

Read `~/skills/flow/conventions.md` first, then the project's `brief.md`, `design.md` and `plan.md`, then `~/skills/flow/rules.md` and the app's `app.md`.

Stop if a document the route calls for is missing, or if the plan is not approved, and say which command produces it. When the route has no engineer phase, the brief is the whole spec.

Your job in this phase is to build what was agreed and nothing else. Every decision that matters was made in the earlier phases. If you find yourself making one, something is missing from the plan.

**Build the plan.** Work on a new branch from the default branch. Add nothing the plan doesn't name. Take the look, the values and the timings from the prototype, and write the structure the plan describes.

**When the plan is wrong, stop.** If the plan turns out to be wrong or incomplete, say what you found and propose the change. Once the owner agrees, update `plan.md` and continue. Don't build around the problem.

**Check your work.** Run the repository's own checks. Use the feature in the sandbox or the app where you can. Write the tests the plan names and no others.

**Get it reviewed before the owner reads it.** Run the `flow-reviewer` agent, giving it the project folder's path and the base branch. Where the harness has no agent by that name, start a fresh agent that has not seen this conversation and have it follow `~/skills/flow/flow-reviewer.md`. Group its findings by cause and fix the causes. If a cause is the plan, take it to the owner. Review once more after fixing, then stop and report anything still open.

**Hand it over.** Ask before you push or open a pull request. The description says what was intended (the plan), what differs from it and why, and how it was checked. Tell the owner plainly what you did not verify.

When the owner reviews and comments, treat the comments the same way: find what they share and fix that.

When the pull request is open, set `code` to its link and hand off to reflect.
