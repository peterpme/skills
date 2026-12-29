# Caching, Memoization, And Request Dedupe

Use this when memoizing expensive lookups, caching per-key results with TTL, deduplicating concurrent identical calls, or considering request batching.

Do not hand-roll a `Map` + timestamp + prune-loop cache in Effect code. `effect/Cache` already owns keyed memoization, TTL, capacity bounds, and in-flight deduplication.

## Chooser

- Value per key: `Cache`.
- One value, no key: `Effect.cached` / `Effect.cachedWithTTL`.
- Scoped resource per key, kept until TTL or eviction: `ScopedCache`.
- Scoped resource per key, released when its last user leaves: `RcMap`. A whole layer per key: `LayerMap` (`SERVICES_LAYERS.md`).
- N interchangeable resources leased one at a time: `Pool`.
- Many keys answered by one batch endpoint: `Effect.request` + `RequestResolver`.

## Core Rules

- A cache stores the lookup's `Exit`, and the default `timeToLive` is infinite: without one, a failed lookup keeps failing for that key until it is invalidated, refreshed, or evicted. Give every cache a `timeToLive`, exit-aware when the lookup can fail.
- `Cache.make({ capacity, lookup, timeToLive })` caches per-key lookups with one fixed TTL for all entries.
- `Cache.makeWith(lookup, { capacity, timeToLive(exit, key) })` computes TTL per entry from the lookup's `Exit` — the tool for "cache successes, not failures".
- Concurrent `Cache.get` calls for the same missing key share one pending lookup — dedupe is built in; do not add your own in-flight tracking.
- `capacity` is required; a finite capacity bounds the cache (`Infinity` disables eviction), so stop writing manual prune/evict loops.
- Return a zero TTL (`0` or `"0 millis"`) from `timeToLive` to avoid caching an entry (failures, degraded fallbacks) without failing the caller.
- `Cache.invalidate(cache, key)` / `Cache.refresh(cache, key)` handle explicit staleness; `Cache.has` checks without triggering a lookup.
- Cache construction is effectful. Build the cache once in the owning layer/scope and share the handle; a cache built per call caches nothing.
- For a single value (no key), use `Effect.cached(effect)` or `Effect.cachedWithTTL(effect, ttl)` instead of a one-key Cache. `ttl` may be `(exit) => Duration.Input`, so a failure can expire at once.

## Exit-Aware TTL (cache successes, skip degraded results)

```ts
import { Cache, Duration, Effect, Exit } from "effect"

const makeResolver = Effect.gen(function* () {
  const cache = yield* Cache.makeWith(
    (channelRef: string) => resolveUncached(channelRef), // never-failing, returns { where, cacheable }
    {
      capacity: 300,
      timeToLive: (exit) =>
        Exit.isSuccess(exit) && exit.value.cacheable ? "10 minutes" : Duration.zero,
    },
  )
  return (channelRef: string) =>
    Cache.get(cache, channelRef).pipe(Effect.map((resolved) => resolved.where))
})
```

This replaces a hand-rolled `Map<string, { value, expiresAtMs }>` plus prune logic, and upgrades it: repeated rows pointing at the same key during one burst share a single provider call.

## Cached And Pooled Resources

Values that need cleanup (connections, clients, sessions) live in a scope-aware structure built in the owning layer.

```ts
// Kept until TTL or eviction. One options object: `lookup` goes inside it, unlike `Cache.makeWith`.
const connections = yield* ScopedCache.makeWith({
  lookup: (tenant: string) => connect(tenant),
  capacity: 50,
  timeToLive: (exit) => (Exit.isSuccess(exit) ? "30 minutes" : Duration.zero),
})
const connection = yield* ScopedCache.get(connections, "acme")

// Reference-counted: released `idleTimeToLive` after the last user's scope closes.
const perTenant = yield* RcMap.make({
  lookup: (tenant: string) => connect(tenant),
  idleTimeToLive: "1 minute",
})
const count = yield* Effect.scoped(
  Effect.flatMap(RcMap.get(perTenant, "acme"), (connection) => connection.query("select 1")),
)

// Ten interchangeable connections; each lease returns when its scope closes.
const pool = yield* Pool.make({ acquire: connect("shared"), size: 10 })
const pooled = yield* Effect.scoped(
  Effect.flatMap(Pool.get(pool), (connection) => connection.query("select 1")),
)
```

`Pool.makeWithTTL({ acquire, min, max, timeToLive })` sizes the pool between bounds and retires idle members.

## Expensive Client Acquisition Belongs In The Layer, Not The Lookup

A cache cannot fix a lookup that pays a scoped acquisition per call, such as SDK client construction or authentication. Acquire clients once via the owning layer (`Layer.build` inside a `Layer.unwrap(Effect.gen(...))` composition, or a service dependency) so the cached lookup is a plain call:

```ts
// Bad: every cache miss acquires a fresh client
const lookup = (id: string) =>
  getRecord(id).pipe(Effect.provide(apiClientLayer(options)))

// Good: client built once for the layer's lifetime; misses are one API call
const context = yield* Layer.build(apiClientLayer(options))
const lookup = (id: string) => Context.get(context, ApiClient).getRecord(id)
```

## Request Batching (`Effect.request` + `RequestResolver`)

Batching exists for backends with a real batch endpoint: the resolver receives an array of pending requests and can collapse them into one wire call.

- Use it when the API can answer N keys in one call (SQL `IN (...)`, DataLoader-style endpoints, batch GET).
- Do not reach for it when the backend only has per-item endpoints (most REST provider APIs): a batched resolver still loops one call per entry, so it buys nothing over `Effect.forEach(items, f, { concurrency })` plus `Cache` for dedupe/memoization.
- `RequestResolver.batchN(resolver, n)` bounds batch size; `RequestResolver.makeGrouped` groups requests that must resolve through different targets.
- `RequestResolver.setDelay("10 millis")` widens the batching window; `RequestResolver.withCache({ capacity })` memoizes repeated identical requests on the resolver itself, so it needs no second `Cache` in front.

Selection guide:

- Same key requested repeatedly over time → `Cache`.
- Same key requested concurrently in one burst → `Cache` (shared pending lookup).
- Many distinct keys, backend has a batch endpoint → `Effect.request` + `RequestResolver`.
- Many distinct keys, per-item endpoint only → `Effect.forEach(..., { concurrency: n })`, optionally through a `Cache`.

## Review Checklist

- The cache is built once, in the owning layer, and its handle is shared.
- It has a finite `capacity` and a `timeToLive`; failures and degraded fallbacks get a zero TTL.
- The lookup is a plain call; clients it needs were acquired by the layer.
- Batching appears only where the backend has a batch endpoint.
