# Services, Layers, And Modules

Use this when defining service tags, module surfaces, layer implementations, keyed layers, runtime wiring, typed errors, or `Effect.fn` operation boundaries.

## Module Surface

Preferred app modules use file-local role names and one canonical ES module namespace projection.

```ts
export interface Interface {
  readonly get: (id: UserId) => Effect.Effect<User, NotFound | PersistenceError>
}

export class Service extends Context.Service<Service, Interface>()(
  "@app/UserRepo",
) {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient

    const get = Effect.fn("UserRepo.get")(function* (id: UserId) {
      // ...
    })

    return Service.of({ get })
  }),
)

export class NotFound extends Schema.TaggedError<NotFound>()(
  "UserRepo.NotFound",
  { id: UserId },
) {}

export * as UserRepo from "./user-repo.js"
```

Consumers use the module namespace.

```ts
import { UserRepo } from "./user-repo.js"

const program = Effect.gen(function* () {
  const repo = yield* UserRepo.Service
  return yield* repo.get(id)
})
```

The self-export is deliberate. It lets the file remain the module while giving every consumer the same domain-first name, without a TypeScript `namespace`, wrapper object, or repeated consumer-side aliases.

```ts
// Sibling module: import the owning leaf directly.
import { UserRepo } from "./user-repo.js"

// Folder or package barrel: relay the identity established by the leaf.
export { UserRepo } from "./user-repo.js"
```

Guidance:

- Do not name the tag class `UserRepo` inside `user-repo.ts`; the module namespace is the domain name.
- Single-file modules self-export their canonical namespace at the bottom: `export * as UserRepo from "./user-repo.js"`.
- Sibling modules import that namespace from the owning leaf; they do not import through their own aggregate barrel.
- Folder and package barrels relay established leaf identities with `export { UserRepo } from "./user-repo.js"`.
- The resulting `UserRepo.UserRepo === UserRepo` self-reference is harmless; do not use it.
- Export only intentional surface; keep local schemas, row codecs, helpers, and implementation details unexported.
- Do not introduce TypeScript `namespace` declarations for organization.
- Use a named service class such as `class UserRepo extends Context.Service...` when an external library or existing codebase does not use module namespace style. Upstream docs use that form with `static readonly layer`; in house-style repositories the module namespace with a free `layer` wins.

## Layer Constructors

Choose the layer constructor that matches the thing produced.

```ts
Layer.succeed(Service, impl)       // already-built service
Layer.sync(Service, () => impl)    // lazy synchronous service
Layer.effect(Service, makeEffect)  // effectful service acquisition
Layer.effectDiscard(startEffect)   // no service: startup work or a forked background fiber
```

Guidance:

- Default real implementations to `Layer.effect(Service, Effect.gen(...))`.
- Use `Layer.effectContext(...)` when one acquisition intentionally supplies multiple services, especially first-class test stubs or one client backing several service tags.
- Use `Layer.unwrap(...)` when config or runtime discovery chooses/builds the layer.
- Use `Layer.fresh(...)` or `Effect.provide(layer, { local: true })` only when a test or operation needs isolated acquisition.
- Use `Context.Reference` rarely, only for ambient/defaultable runtime references where a safe default is real: `Context.Reference<boolean>("@app/FeatureFlag", { defaultValue: () => false })`.

## Background Fibers And Keyed Locks

Layer-owned long-lived consumers follow `STREAMS.md`: a layer that only runs background work is `Layer.effectDiscard(...)` with `Effect.forkScoped` inside. For background work started by an operation, create a `FiberHandle` (one job), `FiberMap` (one job per key), or `FiberSet` in the layer so the layer scope interrupts it.

`run` forks with the caller's context, including the caller's `Scope`. Wrap the child in `Effect.scoped(...)` so its resources belong to the child, not to the short operation that started it.

```ts
const executions = yield* FiberMap.make<ExecutionId>()

const start = Effect.fn("Executions.start")(function* (id: ExecutionId) {
  yield* FiberMap.run(executions, id, Effect.scoped(execute(id)), { onlyIfMissing: true })
})
```

For per-key mutual exclusion, use an `RcMap` of single-permit semaphores; idle keys are released instead of growing a lock map.

```ts
const locks = yield* RcMap.make({ lookup: (_: string) => Effect.succeed(Semaphore.makeUnsafe(1)) })

const withLock = <A, E, R>(key: string, effect: Effect.Effect<A, E, R>) =>
  Effect.scoped(Effect.flatMap(RcMap.get(locks, key), (lock) => lock.withPermit(effect)))
```

## Keyed Layers

When each key (tenant, shard, workspace) needs its own built layer, declare a `LayerMap.Service`. It builds a key's layer on first use, shares it between concurrent users, and releases it after `idleTimeToLive`.

```ts
export class PoolMap extends LayerMap.Service<PoolMap>()("@app/PoolMap", {
  lookup: (tenantId: string) => DatabasePool.layerFor(tenantId),
  idleTimeToLive: "1 minute",
}) {}

const users = yield* listUsers.pipe(Effect.provide(PoolMap.get(tenantId)))
```

`listUsers` depends only on `DatabasePool.Service`; `PoolMap.layer` is provided once in the runtime layer, and `PoolMap.invalidate(key)` forces a rebuild on next use. For keyed values and resources that are not layers, read `CACHING.md`.

## Runtime Wiring

- Use `Layer.provide(...)` to hide an implementation dependency.
- Use `Layer.provideMerge(...)` only when the dependency should remain exposed for downstream consumers.
- Use `Layer.mergeAll(...)` for independent exposed layers.
- Prefer flat, topologically sorted runtime layer values with named subgraphs.
- Avoid hiding important authority or lifecycle dependencies behind broad invisible provisioning.

## Runtime Ownership

- Use one module-scoped `ManagedRuntime` per process or isolate, shared by every handler. Do not create runtimes per request.
- Never dispose it when the host has no shutdown hook (serverless isolates); warm reuse is the point.
- Layers are memoized for the runtime's lifetime. Pass requests, execution contexts, and per-request connections as operation arguments, never through layers.
- When a heavy dependency must not block cheap paths, build a cheap tier and a heavy tier that extends it. The heavy tier reuses the cheap tier's built services, and its build failure leaves the cheap tier serving.
- Runtimes share built layers through one `MemoMap`. Memoization is by layer reference, so both runtimes must name the same `ControlLayer` value, not two calls of a layer factory.

```ts
const memoMap = Layer.makeMemoMapUnsafe()

const runtime = ManagedRuntime.make(ControlLayer, { memoMap })

const heavyRuntime = ManagedRuntime.make(
  HeavyLayer.pipe(Layer.provideMerge(ControlLayer)),
  { memoMap },
)

export const handle = (request: Request) => runtime.runPromise(route(request))
```

## Effect.fn

Use extra `Effect.fn(...)` arguments for wrappers that apply to the whole function call. Each transform receives `(effect, ...originalArgs)`.

```ts
const readAttachment = Effect.fn("Attachment.read")(
  function* (ref: AttachmentRef) {
    return yield* api.read(ref)
  },
  (effect, ref) =>
    effect.pipe(
      attachmentError("Attachment.read", { attachmentId: ref.id }),
    ),
)
```

Good whole-function transforms: error classification, localized recovery, log annotations, spans, retry, timeout, cleanup, small local provisioning, result mapping, and `Effect.scoped`.

Guidance:

- Keep the generator body focused on the core workflow.
- Wrappers go in as extra arguments, never as `.pipe(...)` on the `Effect.fn(...)` result.
- When inference widens or a signature should be pinned, annotate the generator: `function* (id: UserId): Effect.fn.Return<User, NotFound> { ... }`.
- Use transforms when the wrapper needs original arguments.
- Do not build long clever pipelines; one or two transforms is usually enough.
- Do not use this for local branch-level handling inside the workflow.

## Operation Error Helpers

For boundary errors with operation labels, prefer a shared curried `mapError` helper over hand-writing wrappers in every module.

```ts
const persistenceError = operationError(PersistenceError.make)

const row = yield* query.pipe(
  persistenceError("UserRepository.findById"),
)
```

Name the local helper after the error it produces, such as `persistenceError`, `projectionError`, or `processingError`. Use `Effect.fn(...)` and spans for observability in addition to payload labels, not instead of them.
