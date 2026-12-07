---
name: grilling
description: "Use at the start of every task, before you build, to agree with Peter on the goal and plan; also when he says grill me, ask me first or interview me. Rounds scale with the size of the work: a small fix is one or two questions, a feature is a full round. In scheduled or /overnight runs nobody answers: don't ask, take your picks and log them as the overnight skill says. Ask only about the goal and priorities, never what code, docs or a quick test can answer. Not when Peter started a flow command (1-discover to 5-reflect, board): that command asks its own questions."
---

# Grilling

Interview Peter until no answer would change the build. Facts are yours to find; decisions are his. After Matt Pocock's `grilling`.

1. **Look first.** Reread the request, then the repo's agents file and docs, the code it touches, earlier threads and PRs, and the ticket. A question any of them answers, or that a lookup or a quick test settles, is not a question: record the answer as a decision with its source. Engineering choices are yours too.
2. **Size it.** A small fix gets one or two questions; a feature gets a full round. In a scheduled or `/overnight` run, ask nothing: take your picks and log them as `overnight` says. Ask only about the goal and priorities.
3. **Ask in rounds.** A round is every open decision whose prerequisites are settled, numbered, each with your pick, worded so "yes" takes it. A question that depends on another still open waits for a later round.
4. **Wait for his answers.** If he answers part, or moves on, say in one line that you are taking your picks for the rest, and go. Never post a question again.
5. **Stop when no answer would change the build.** His answers become the decisions on the ticket; unanswered questions go there with your picks.
