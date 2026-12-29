---
name: api-design
description: "Design or audit an API, module boundary, or codebase structure using six lenses and real call-site ergonomics."
source: https://skills.kitlangton.com/skills/api-design/SKILL.md
disable-model-invocation: true
---

# API Design

Six lenses for judging a design. They overlap: a bad design usually lights up under several at once, and that overlap is the signal. Examples are TypeScript; the principles hold in any language, and language- or framework-specific idioms live in their own skills.

## Principles

### 1. Single source of truth

Store each fact once and derive everything else. *Test:* if the inputs change later, should this value change too? Yes: compute it. No: it is a historical fact (the price on a past receipt), so store it. A private, rebuildable cache is fine.

```ts
// Before: total is a second copy of items, free to disagree
type Cart = { items: Item[]; total: number }

// After: derived on demand; the receipt freezes what was actually charged
type Cart = { items: Item[] }
const total = (cart: Cart) => cart.items.reduce((sum, i) => sum + i.price * i.qty, 0)
type Receipt = { items: Item[]; paid: number }
```

### 2. Functional core, imperative shell

Put complex or stateful decisions in pure functions: inputs in, decision value out, I/O at the edge. Property tests, state-machine tests, simulations and shadow runs then cost almost nothing. Trivial glue stays as it is.

```ts
// Before: the rule can't run without a database, a clock and a mailer
async function remind(id: string) {
  const inv = await db.invoices.get(id)
  if (inv.paid || Date.now() < inv.dueAt) return
  await mailer.send(inv.email, Date.now() < inv.dueAt + 7 * DAY ? "nudge" : "final")
}

// After: the core decides, the shell fetches and acts
const reminder = (inv: Invoice, now: number): "none" | "nudge" | "final" =>
  inv.paid || now < inv.dueAt ? "none" : now < inv.dueAt + 7 * DAY ? "nudge" : "final"

async function remind(id: string) {
  const inv = await db.invoices.get(id)
  const kind = reminder(inv, Date.now())
  if (kind !== "none") await mailer.send(inv.email, kind)
}
```

### 3. Make illegal states unrepresentable (Parse, don't validate)

Model real structural states as a union, up to the point of absurdity. Parse messy value invariants (IDs, emails, card numbers) once at the boundary into a branded or opaque type, so the inside works with proof instead of re-validating raw values.

```ts
// Before: 8 combinations, 3 legal; every function taking an email re-checks it
type Signup = { loading: boolean; user?: User; error?: string }
declare function invite(email: string): void

// After: only the legal states exist; holding an Email proves it parsed
type Signup = { state: "loading" } | { state: "done"; user: User } | { state: "failed"; error: string }
type Email = string & { readonly __brand: "Email" }
declare function parseEmail(raw: string): Email | undefined // the one check, at the boundary
declare function invite(email: Email): void
```

### 4. Declarative replace over incremental mutation

Say what the state *is* rather than the steps to reach it. When a single owner holds the full state, replacing the whole value makes retries safe, undo trivial, and half-applied states impossible. When several concurrent writers each contribute (counters, spend, logs), send idempotent deltas or events.

```ts
// Before: a retry inserts twice; a crash between the calls leaves half a change
await layout.insert(dashboard, 1, chart)
await layout.remove(dashboard, 3)

// After, single owner: set the whole value
await layout.set(dashboard, [header, chart, table])

// After, concurrent writers: a whole-value set would erase another writer, so send an event deduplicated by id
await spend.record({ id: chargeId, account, cents: 500 })
```

### 5. Orthogonality

Keep independent axes independent. Complecting shows up as sibling handlers copy-pasted per product, two concerns braided into one flag, or a positional boolean tail. Aim for one explicit, regular, composable call shape over convenience wrappers and "reads like English" sugar.

```ts
// Before: a sibling per combination, then a boolean tail for the rest
exportUsersCsv(); exportUsersJson(); exportOrdersCsv()
exportData("orders", true, false)

// After: one named argument per axis
exportData({ table: "orders", format: "csv", gzip: true })
```

### 6. Encapsulation

Each module hides one changeable decision, its secret: storage, wire format, key layout, TTL, retry policy. *Test:* change that decision and count the callers outside the module that must change. Each one is a leak. A module that hides nothing is a fake seam: delete it.

```ts
// Before: every caller knows the store, the key layout, the encoding and the TTL
await redis.set(`session:${user.id}`, JSON.stringify(session), "EX", 3600)

// After: all four can change inside one module
await sessions.save(user.id, session)

// Fake seam: hides nothing, so delete it and call the client
const getUser = (id: string) => userClient.getUser(id)
```

## Workflows

### Designing with the user

- Start from real call sites with real data, before any implementation or type scaffolding.
- List the real use cases, failure and timeout cases included. For each, peel apart **What** (the pure rule), **Who** (product, role), **When / Where** (timing, concurrency, storage) and **How** (mechanism). The seams and the complected axes show where those separate.
- Adjust one thing at a time. The shape is settled when every use case reads cleanly as a call site and the user has no more changes. Stop there; implement when the user asks.

### Auditing an existing codebase

- Pin a commit SHA, then fan out fast read-only workers. Slice by lens (one or two principles per pass, plus failure-mode passes when hunting live bugs), by module or area, or a mix; codebase size decides. Let passes overlap: **convergence** on the same spot is a strong ranking signal.
- Each worker verifies in the real code, tries to **disprove** each finding first (a guard, a test, or a comment that makes it intentional), and reports at most ~6 so nothing pads.
- A stronger model drops false positives and groups the survivors into small, focused refactors. Done when every finding cites file and line at the pinned SHA and survived disproof.
