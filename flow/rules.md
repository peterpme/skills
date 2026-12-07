# Rules

The owner's standards for code. They outrank your defaults. Each rule carries its reason so that you can judge the cases it doesn't name.

Reflect is the only command that edits this file, and it must stay within one page. A new rule replaces or sharpens an old one where they overlap.

1. **Build what the brief asks, then stop.** The "Not doing" list is part of the spec. Work beyond it is design nobody agreed to, and the owner has to read, question and maintain it.

2. **Use the smallest structure that works.** Every piece must answer "what breaks without this?" If nothing breaks, remove it. Layers, options and hooks added for later make today's change harder to read and tomorrow's harder to make.

3. **Change the source.** When an API or module is wrong for the job, change it and update every caller. Wrapping it, or patching around it at the call sites, leaves the wrong thing in place and adds a second thing to maintain.

4. **Delete what you replace.** Keep no backups, no old version beside the new one, no commented-out code and no compatibility shims inside the repository. Git has the history.

5. **Don't guard against states that can't happen.** Inside the codebase, trust the types and the callers. Validate at the edges: user input, the network, storage. A check for an impossible state hides which states are real.

6. **Give each piece of state one owner.** Everything else reads it from there. When one change needs matching edits in several places, the pieces are not connected, and the next change will break one of them.

7. **Type it properly.** No `any`, and model state so that combinations which can't occur can't be written.

8. **Test what someone would notice breaking.** That means state transitions, money math and parsing at the edges. Don't test wiring, don't mock your own code, and don't write tests for coverage. If the plan names no tests, write none.

9. **Fix causes.** When review turns up several problems, find what they share and fix that. If the cause is the plan, say so and change the plan first.
