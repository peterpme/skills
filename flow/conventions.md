# How the flow commands work

Every flow command reads this file first. It covers what the commands share. Each command's own file covers its phase.

The owner builds features in five phases: discover, design, engineer, build, reflect. Each phase runs in its own session and ends with a short document. The next phase starts in a new session by reading those documents, so nothing from this conversation carries over except what you write down.

## Where things live

The commands and what they share are in the skills repo, checked out at `~/skills`:

- `~/skills/flow/rules.md`: the owner's standards for code.
- `~/skills/flow/flow-reviewer.md`: the reviewer that Build runs.

What the commands write is under `~/flow`, on this machine and outside any repository. The skills repo is public, so nothing about a project goes into it. Create a file or folder under `~/flow` when it is missing.

- `inbox.md`: raw feedback on how the work went.
- `apps/<app>/app.md`: what the commands need to know about one app, such as how to run it and its checks and where its sandbox is. Add to it whenever you had to find something out that the next session would have to find out again.
- `apps/<app>/<project>/`: one folder per project, holding `brief.md`, `design.md` and `plan.md`.

`<app>` is the repository's name, taken from its remote so that it is the same in every worktree: `basename -s .git "$(git remote get-url origin)"`. With no remote, use the folder name of the main checkout.

`<project>` is a short lowercase name with hyphens, such as `toast`. The text after the command names it. If there is none and exactly one project in this app is unfinished, use that one. Otherwise list the app's projects and ask.

## The status block

`brief.md` starts with this block. It is the only record of where a project stands, so keep it true.

    ---
    project: toast
    app: wallet
    route: discover, design, engineer, build, reflect
    phase: design
    next: Settle the dismiss gesture, then finish the state table
    code: branch proto/toast
    updated: 2026-12-07
    ---

- `route` lists the phases this job needs. Discover decides it.
- `phase` is the phase in progress, or `done` or `dropped`.
- `next` is the next concrete step, written so that someone with no context could take it.
- `code` is the branch or pull request, or `none`.

`plan.md` starts with the line `Approved: no`, which becomes the date once the owner approves it.

## Write as you go

The owner may stop at any moment and come back weeks later in a new session. Record each decision in the phase's document when it is made, and keep `next` and `updated` current whenever you finish a piece of work.

## What outranks what

A flow command is the whole process for its work, so follow it alone. Its questions take the place of the `grilling` skill, and its brief takes the place of a ticket. Load another skill only when the repository's own instruction files name it for the code you are reading or changing.

On scope, structure and tests, the brief, the design, the plan and `rules.md` outrank your own defaults and the repository's instruction files (`AGENTS.md`, `CLAUDE.md`). The repository's files decide how to run, lint, build and commit.

The brief's "Not doing" list binds every phase. When you see something worth doing that is outside it, add a line under "Later" in the brief and leave the work alone.

## Feedback

When the owner corrects how you worked, or is frustrated with the process or with the quality of the code, append an entry to `~/flow/inbox.md` and carry on:

    ## 2026-12-07 wallet/toast, build
    > the owner's words, verbatim
    What happened, in one line.

Log complaints about how the work was done. An ordinary product decision, such as "make it blue", is not feedback.

## Handing off

When a phase is finished, set `phase` to the next one on the route and tell the owner the command for it, for example `/3-engineer toast`.

The next phase belongs in a new session. In T3 Code, offer to open it. If the owner agrees, start a new thread with the thread launch tool (`t3_thread_launch`):

- title: `<project> · <phase>`
- first message: the command, such as `/3-engineer toast`
- model: from the table below

| Phase | Model |
|---|---|
| discover | claude-fable-5-2 |
| design | claude-haiku-5-5 |
| engineer | claude-fable-5-2 |
| build | claude-opus-5-5 |
| reflect | claude-opus-5-5 |

Design and build change code, so give each its own worktree on a new branch from the default branch. The other phases can use the project checkout. If you have no way to open a thread, give the owner the command and the model to pick.
