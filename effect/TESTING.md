# Testing

Use this when writing Effect tests, property tests, tests involving time, retry, schedules, concurrency, workers, services, fakes, or config.

```ts
import { expect, it, layer } from "@effect/vitest"
import { TestClock, TestConsole } from "effect/testing"
```

## Choose The Cheapest Test

- Pure core (parsers, decisions, reducers that return values, `Result`, or tagged enums): plain `it(...)` tables and `it.prop(...)`. No Effect, layer, or clock.
- Effectful shell (services, layers, time, concurrency): `it.effect(...)`, and `it.effect.prop(...)` when a law must hold across generated inputs.

Both `prop` forms take Schemas (or `Arbitrary` values) as generators and shrink failures.

```ts
it.prop("overlap is symmetric", [Window, Window], ([a, b]) => {
  expect(overlaps(a, b)).toBe(overlaps(b, a))
})

it.effect.prop("send records every message", [Schema.String], ([id]) =>
  Effect.gen(function* () {
    const notifier = yield* Notifier.TestService
    yield* notifier.send({ id })
    expect(yield* notifier.sentMessages()).toContainEqual({ id })
  }).pipe(Effect.provide(Notifier.testLayer)),
)
```

## Defaults

- Use `it.effect` by default. It already provides `TestClock`, `TestConsole`, and a `Scope`, so `Effect.forkScoped` works in the test body with nothing extra provided.
- Use `it.live` only when real time or live runtime services are the behavior under test.
- Use test layers and `ConfigProvider` rather than global mutation.
- Use `TestClock.adjust(duration)` / `TestClock.setTime(epochMillis)` for sleeps, schedules, retries, leases, and timeouts.
- Fork sleeping effects before advancing `TestClock`.
- Avoid arbitrary `Effect.sleep(...)` in tests; it usually makes tests slow and flaky.
- Assert console output with `TestConsole.logLines` / `errorLines`.
- Assert typed failures, rollback, interruption, finalization, retry bounds, idempotency, concurrency laws, and malformed persistence where relevant.

```ts
it.effect("finds a user", () =>
  Effect.gen(function* () {
    const users = yield* UserRepo.Service
    const result = yield* users.find(UserId.make("u1"))
    expect(Option.isSome(result)).toBe(true)
  }).pipe(Effect.provide(UserRepo.testLayer)),
)

it.effect("gives up after a minute", () =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkScoped(pollUntilReady.pipe(Effect.timeout("1 minute"), Effect.exit))
    yield* TestClock.adjust("1 minute")
    expect(Exit.isFailure(yield* Fiber.join(fiber))).toBe(true)
  }),
)
```

## Shared Layers

`Effect.provide(testLayer)` inside a test builds a fresh layer for that test. `layer(testLayer)("name", (it) => { ... })` builds it once for the block and tears it down in `afterAll`, so state carries from one test to the next; pass `{ buildPerTest: true }` to keep the block form with a fresh build per test.

```ts
layer(Notifier.testLayer)("Notifier", (it) => {
  it.effect("starts empty", () =>
    Effect.gen(function* () {
      const notifier = yield* Notifier.TestService
      expect(yield* notifier.sentMessages()).toEqual([])
    }),
  )
})
```

## Synchronization Instead Of Sleeps

- Use `Latch` for valueless "this happened" signals: readiness, settlement/idle, startup and test gates.
- Use `Deferred<A, E>` when waiters need the result itself — a value or a failure — delivered exactly once.
- Use `Queue` for handing test-controlled work or observed events across fibers.
- Use `Ref` for shared test observation state.
- Use explicit test hooks when the production boundary can expose a deterministic synchronization point.

```ts
it.effect("publishes exactly once", () =>
  Effect.gen(function* () {
    const published = yield* Queue.unbounded<Message>()
    const ready = yield* Latch.make()

    const runWorker = makeWorker({
      onReady: () => ready.open,
      onPublish: (message) => Queue.offer(published, message),
    })

    yield* runWorker.pipe(
      Effect.forkScoped,
    )

    yield* ready.await
    const message = yield* Queue.take(published)

    expect(message).toEqual(expectedMessage)
  }),
)
```

## Latch Vs Deferred

`Latch.make()` starts closed; `latch.open` releases current and future `latch.await` / `latch.whenOpen` waiters, and `latch.close` re-arms it. `Latch.makeUnsafe(false)` / `latch.openUnsafe()` are the synchronous variants for non-Effect construction sites.

Signal settlement with a `Latch`, not by pushing an exit through a `Deferred` error channel: completing a `Deferred` with an exit whose cause contains an interrupt interrupts the suspended waiters it resumes (documented on `Deferred.interrupt`). When some consumers want the outcome, store it as a success value (`Deferred<Exit.Exit<A, E>>`) and let them `Effect.flatten` it.

## First-Class App Test Stubs

Use `TestInterface extends Interface`, `TestService`, and `testLayer` for reusable/stateful fakes.

```ts
export interface Interface {
  readonly send: (message: Message) => Effect.Effect<void, SendError>
}

export class Service extends Context.Service<Service, Interface>()(
  "@app/Notifier",
) {}

export interface TestInterface extends Interface {
  readonly sentMessages: () => Effect.Effect<ReadonlyArray<Message>>
  readonly failNextSend: (error: SendError) => Effect.Effect<void>
}

export class TestService extends Context.Service<TestService, TestInterface>()(
  "@app/Notifier/Test",
) {}

export const testLayer = Layer.effectContext(
  Effect.gen(function* () {
    const sent = yield* Ref.make<ReadonlyArray<Message>>([])
    const nextFailure = yield* Ref.make<Option.Option<SendError>>(Option.none())

    const service = TestService.of({
      send: Effect.fn("Notifier.Test.send")(function* (message) {
        const failure = yield* Ref.getAndSet(nextFailure, Option.none())
        if (Option.isSome(failure)) return yield* failure.value
        yield* Ref.update(sent, (messages) => [...messages, message])
      }),
      sentMessages: Effect.fn("Notifier.Test.sentMessages")(function* () {
        return yield* Ref.get(sent)
      }),
      failNextSend: Effect.fn("Notifier.Test.failNextSend")(function* (error) {
        yield* Ref.set(nextFailure, Option.some(error))
      }),
    })

    return Context.empty().pipe(
      Context.add(Service, service),
      Context.add(TestService, service),
    )
  }),
)
```

Guidance:

- Name layer definitions in camelCase ending in `Layer`: `testLayer`, `emptyConfigLayer`, `inMemoryLayer`. Do not use suffix-first names like `layerTest` (upstream docs do; the house name wins).
- The same object should back both the real `Service` tag and `TestService` tag.
- Production code depends only on the real service tag.
- Tests use `TestService` for control and inspection.
- Hold fake state once (one `Ref` of recorded values) and derive every read from it; assert the resulting state rather than an ordered call log where the law allows.
- Use function-valued service members, including zero-argument operations, so `Effect.fn` fits naturally.
- Use `Layer.succeed` for complete dead-simple static test implementations.
- Use `Layer.mock` only for tiny local partial mocks where omitted members should fail loudly if used.

## Config In Tests

Use `ConfigProvider.layer(ConfigProvider.fromUnknown(...))` when the test should exercise Config decoding.

Use `Layer.succeed(AppConfiguration.Service, config)` when the app wraps decoded config in its own service and the test does not need to exercise env decoding.
