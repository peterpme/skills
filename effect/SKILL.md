---
name: effect
description: "Opinionated guide for building production TypeScript applications with Effect v4. Use when implementing Effect workflows, services, layers, schemas, configuration, schedules, caches, streams, HTTP clients, or tests."
source: https://skills.kitlangton.com/skills/effect/SKILL.md
disable-model-invocation: true
---

# Effect

Use current Effect v4 APIs and the house defaults below. Established project conventions still take precedence unless the task is explicitly changing them.

## Source Rule

The installed package is the source of truth for API shape. This skill holds house decisions and gotchas the package does not state. Check, in order:

- the nearest `AGENTS.md` and any project-local Effect practices doc
- the project-pinned package: `node_modules/effect/package.json` (`version`, `exports`), its bundled `AGENTS.md` and `ai-docs/`, and `src/`
- current upstream Effect source when the installed package does not answer the question

Examples here are typechecked against `effect@4.1.6`. Repositories pin anything from `4.0.0-rc.*` to `4.1.x`, so confirm an API exists in the pinned `src/` before writing it (`@since` tags are a hint, not proof):

- `4.0.0`+ exports subsystems at top-level paths (`effect/http`, `effect/http-api`, `effect/rpc`, `effect/sql`, `effect/persistence`, `effect/reactivity`, `effect/ai`, ...); `4.0.0-rc.*` pins use `effect/unstable/http` and friends.
- `TestClock`, `TestConsole`, and `TestSchema` come from `effect/testing` on every v4 pin; `it.effect` comes from `@effect/vitest`.

## House Style Versus Upstream Docs

The bundled `AGENTS.md` and `ai-docs/` teach upstream style. Take API shape from them and style from this skill. The deliberate differences:

| Upstream example | House rule | Enforced by |
| --- | --- | --- |
| `class User extends Schema.Class<User>("User")({...})` | `Schema.Struct` plus a same-name `interface` | `kit-effect/no-schema-class`, `kit-effect/schema-struct-interface` |
| Tags `"app/Users"`, `"NotFound"` | `Module.Name` or `@scope/Name` on every service, reference, and error tag | `kit-effect/require-namespaced-tag` |
| Domain-named class with `static readonly layer` | File-local `Service`, free `layer`, module self-export | `kit-effect/require-self-export` |

An error's tag string is its runtime `_tag`: `Schema.TaggedError<NotFound>()("UserRepo.NotFound", ...)` is caught with `Effect.catchTag("UserRepo.NotFound", ...)`. (A repository may wrap error classes with its own helper; follow the local convention.)

## Lint Pack

The house rules above are enforced by an Oxlint pack: vendored anti-slop rules plus a `kit-effect` plugin. Repositories commit a synced copy and extend `recommended.json` (Effect) or `recommended-ts.json` (plain TypeScript). The pack itself is not published here; read [LINT.md](LINT.md) for its presets and rules before wiring a repository, approving or proposing a rule, or configuring `effect-run-at-edges`.

```bash
bun <pack>/sync.ts scripts/lint          # copy the pack into a repository
bun <pack>/sync.ts scripts/lint --check  # report drift
```

## Branch Chooser

Read only the branch references that match the task. Each one sits beside this file, at `<skills-dir>/effect/<NAME>.md`.

- Data models, schemas, brands, variants, optional keys, or decoders: read [SCHEMA.md](SCHEMA.md).
- Services, module surfaces, layers, keyed layers, runtimes, background fibers, keyed locks, errors, or `Effect.fn`: read [SERVICES_LAYERS.md](SERVICES_LAYERS.md).
- Runtime config, env variables, `ConfigProvider`, or `layerConfig`: read [CONFIG.md](CONFIG.md).
- Retry, repeat, polling, backoff, jitter, rate-limit-aware policies, or pass loops: read [SCHEDULING.md](SCHEDULING.md).
- Memoization, per-key TTL caches, deduplicating concurrent lookups, cached or pooled resources, or request batching: read [CACHING.md](CACHING.md).
- Streams, event sources, async iterables, queues/pubsubs, pagination, backpressure, or stream consumers: read [STREAMS.md](STREAMS.md).
- Outgoing HTTP calls, Effect HttpClient, status handling, or HTTP rate limiting: read [HTTP_CLIENTS.md](HTTP_CLIENTS.md).
- Effect tests, property tests, time, sleeps, concurrency synchronization, or fakes: read [TESTING.md](TESTING.md).

If a task spans several branches, read all matching files before editing.

## Design Lenses

`api-design` owns the six general principles; load it when shaping a module, API, or codebase structure. Effect expresses them this way:

- **Single source of truth:** one schema per contract; derive the rest (`typeof X.Type`, `.fields`, `Schema.fieldsAssign`).
- **Functional core, imperative shell:** decisions are pure functions returning plain values, `Result`, or closed unions; services and layers are the shell. The core gets `it.prop`, the shell gets `it.effect`.
- **Parse, don't validate:** decode once at the boundary into branded schemas and closed unions; inner functions take `UserId`, never `string`.
- **Declarative replace:** a single owner sets whole values (`Ref.set`, `SubscriptionRef.set`); policies are values (`Schedule`, `Layer`), not loops and call sequences.
- **Orthogonality:** one concern per combinator (`Schedule` for retry, `Effect.timeout`, a `concurrency` option, `Effect.fn` for tracing), composed at the call site instead of a sibling function per combination.
- **Encapsulation:** a module is `Interface` + `Service` + `layer`; the layer hides storage, transport, TTL, and retry policy. `Layer.provide` hides a dependency; `Layer.provideMerge` exposes one on purpose.

## House Defaults And Gotchas

Only what the bundled `AGENTS.md` and linter do not already say:

- **Pure code stays pure:** use `Result.gen` or plain functions for synchronous parsing and decisions; do not drag pure code into `Effect`.
- **Closed unions:** model state machines, decisions, and variant payloads as a closed discriminated union with a named discriminator (e.g., `kind` / `outcome`) consumed by an exhaustive `switch`. Use `Data.TaggedEnum` only when you need structural equality/hashing, and `Schema.TaggedUnion` for wire/persisted variants.
- **Time:** the pure core takes `now` as a parameter; the shell reads `Clock` / `DateTime.now` once per operation (avoiding `Date.now()` and preventing two reads in one decision from straddling a window).
- **`Context.Reference`:** never give a plausible-looking default to a `Reference` carrying required authority, credentials, policies, or services — a layer graph that forgets to provide it will silently run on the default.
- **Async caching:** never hand-roll an async `Map` cache; use `Cache.make` with an explicit `timeToLive` or exit-aware `Cache.makeWith` (the default TTL is infinite and **caches failures**). A bounded synchronous `Map` behind a module constructor taking explicit `now` is fine in pure/hot-path code.
- **Streams & HTTP gotchas:** `Stream.callback` needs its own cleanup finalizer; `HttpClient.withRateLimiter` retries `429` forever unless you set `times`.
- **Logs:** lowercase dotted event names (`"workspace.setup_failed"`) with structured fields via `Effect.annotateLogs`; use `Effect.annotateLogsScoped` to attach a decision to the request's existing event instead of emitting a second log line.
- **Errors & validation:** prefer typed-error recovery (`catchTag`, `catchIf`) over `catchCause` (which also catches defects). Decode untrusted input with `Schema.decodeUnknownEffect`; construct typed values with `schema.makeEffect` (fails with `SchemaIssue.Issue`) or throwing `schema.make`.

## Boundary Rules

- **Truthful reads:** catch or retry only when the boundary has a truthful response. `Effect.option` or `orElseSucceed(() => undefined)` on a read turns an outage into a normal-looking absence; return a value that states the read failed.
- **Idempotent, accounted retries:** retry only proven-idempotent operations, and treat every retry as a real dispatch that goes through the same rate limits, concurrency gates, and accounting as the first attempt.
- **Visible exhaustion:** let exhausted failures remain visible unless the boundary has a real fallback.
