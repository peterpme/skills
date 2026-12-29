# Effect Lint Pack

Oxlint rules for TypeScript and Effect v4: the vendored anti-slop rules (provenance in `anti-slop/UPSTREAM.md`) and the `kit-effect` plugin. `lint/` is the canonical pack; repositories commit a synced copy so CI stays hermetic. Change rules here, then re-sync copies.

## Presets

- `recommended-ts.json` — plain TypeScript: high-signal, framework-agnostic `anti-slop` rules only.
- `recommended.json` — Effect v4: extends `recommended-ts.json` and adds `anti-slop/require-safety-comment-for-type-assertion`, `anti-slop-effect`, and `kit-effect`.

## Sync A Copy

```bash
bun <pack>/sync.ts scripts/lint                     # copy the full pack into a repository
bun <pack>/sync.ts scripts/lint --check             # report drift
bun <pack>/sync.ts scripts/lint --ts-only           # plain TypeScript only (no Effect plugins or recommended.json)
bun <pack>/sync.ts scripts/lint --ts-only --check   # report drift against the plain-TypeScript pack
```

The full copy holds every pack file except `sync.ts`; `--ts-only` omits `kit-effect/`, `anti-slop/effect/`, and `recommended.json`.

## Wire A Repository

- Extend `./scripts/lint/recommended.json` (Effect) or `./scripts/lint/recommended-ts.json` (plain TypeScript) from `.oxlintrc.json`. Both declare `"plugins": []`, so extending them registers only the JS plugins and leaves built-in Oxlint plugins unchanged.
- Keep only repository-specific ignores, overrides, and exceptions in `.oxlintrc.json`.
- Exclude the synced copy from lint and format.
- Run the RuleTester suites with `node --test-reporter=dot <copy>/test.ts` (Node, not Bun).
- To scope the pack to some packages of a monorepo, extend both the root config and the preset from each package's `.oxlintrc.json`, repeating the root's `plugins`.
- In repositories that put the namespace self-export first, configure `"kit-effect/require-self-export": ["error", { "position": "first" }]`.

## Rule Bar

`recommended-ts.json` and `recommended.json` are the approved-rule lists. Add a rule only when it carries a clear correctness or boundary signal — no style, naming, formatting, micro-optimization, or fragile name-heuristic rules.

## Rules That Differ From Upstream Effect Docs

Upstream Effect docs use `Schema.Class`, unnamespaced tags (`"app/Users"`, `"NotFound"`), and domain-named service classes. These rules reject that style on purpose:

- `kit-effect/no-schema-class`: `Schema.Struct` plus a same-name `interface` instead of `Schema.Class`, `Schema.TaggedClass`, or `Schema.Opaque`.
- `kit-effect/require-namespaced-tag`: `Schema.TaggedError`, `Context.Service`, `Context.Reference`, and `HttpApiMiddleware.Service` tags are `Module.Name` or `@scope/Name` string literals.
- `kit-effect/require-self-export`: a module exports its own namespace (`export * as UserRepo from "./user-repo.js"`).

## `kit-effect/effect-run-at-edges`

Allows `Effect.run*` and `ManagedRuntime.make` only in files matching its `edges` globs (relative to the working directory). `recommended.json` enables it with no edges; each repository lists its entry points, platform adapters, and composition roots in `.oxlintrc.json` and turns the rule off for tests and scripts by override. Anywhere else, return the Effect, or disable the line with a reason.
