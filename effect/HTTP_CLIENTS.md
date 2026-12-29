# HTTP Clients

Use this when writing outgoing HTTP calls, Effect HttpClient adapters, status classification, HTTP retries, or rate limiting.

Use Effect HTTP client modules for outgoing HTTP in app/provider code: `import { HttpClient, HttpClientRequest, HttpClientResponse, HttpClientError } from "effect/http"` (`"effect/unstable/http"` on `4.0.0-rc.*` pins). Do not introduce raw `fetch` wrappers in application or provider code.

The HTTP modules are marked unstable and gain APIs in patch releases. Entries below tagged with a version need at least that pin; check the pinned `src/http/` first.

## Boundary Shape

HTTP adapter methods should be named effects that own the full boundary:

- construct request
- attach auth and headers
- execute request
- classify status
- decode response body
- map transport/status/decode failures to typed domain errors
- apply retry/rate-limit policy where idempotent

The adapter module is the one place that knows the base URL, auth scheme, status-to-error mapping, and retry policy; call sites see `getUser(id)`.

Keep raw provider/network effects outside business services and database transactions.

## Effect HttpClient

Useful APIs:

- `HttpClient.get(...)`, `post(...)`, `put(...)`, `patch(...)`, `del(...)`, `head(...)`, `options(...)`, `query(...)`, `execute(...)` for service accessors.
- `HttpClient.mapRequest(...)` / `mapRequestEffect(...)` for configured client transforms.
- `HttpClientRequest.prependUrl(...)` for base URLs.
- `HttpClientRequest.bearerToken(...)` for bearer auth.
- `HttpClientRequest.acceptJson` for JSON accept headers.
- `HttpClientRequest.bodyJson(...)` for effectful JSON body encoding.
- `HttpClientRequest.schemaBodyJson(...)` for schema-backed JSON body encoding.
- `HttpClient.filterStatusOk` / `HttpClientResponse.filterStatusOk` before decoding when non-2xx responses are failures.
- `HttpClientResponse.schemaBodyJson(...)` for body-only response decoding, `HttpClientResponse.schemaJson(...)` for status/headers/body decoding, and `schemaNoBody(...)` for status/headers decoding.
- `HttpClientResponse.link(response, "next")` (4.1.6) for the URL of a `Link` header relation, as `Option<URL>`.
- `HttpClient.isTransientError` / `isTransientResponse` (4.1.0) to classify failures the way `retryTransient` does.
- `HttpClient.retryTransient(...)`, `timeout(...)` (4.1.2), `withRateLimiter(...)`, and `withCircuitBreaker(...)` (4.0.7) for resilience; see Retry And Rate Limits.

## Configured Client

Configure the client once in the adapter layer; call sites stay plain Effect operations. Use `HttpClient.withScope` + `Effect.scoped` only when you need deterministic connection release on unread/streaming responses (or on Cloudflare Workers pins before `4.0.6`).

```ts
const client = (yield* HttpClient.HttpClient).pipe(
  HttpClient.mapRequest(HttpClientRequest.prependUrl(baseUrl)),
  HttpClient.filterStatusOk,
)

const getUser = Effect.fn("Provider.getUser")(function* (id: UserId) {
  const response = yield* client.get(`/users/${id}`)
  return yield* HttpClientResponse.schemaBodyJson(User)(response)
})
```

An adapter called from plain async code, outside any layer, still shares one client: build it once in a shared runtime-edge module (`FetchHttpClient` exposes its client only as a layer, so that build is a run) and import it, never a per-module `Effect.runSync(Effect.provide(HttpClient.HttpClient, FetchHttpClient.layer))`.

```ts
// src/runtime/http-client.ts, listed in effect-run-at-edges' edges
export const fetchClient = Effect.runSync(
  Effect.provide(HttpClient.HttpClient, FetchHttpClient.layer),
)
```

## Link-Header Pagination

Follow `rel="next"` links with `Stream.paginate`.

```ts
const listUsers = Stream.paginate("/users" as string, (url) =>
  Effect.gen(function* () {
    const response = yield* client.get(url)
    const page = yield* HttpClientResponse.schemaBodyJson(Schema.Array(User))(response)
    const next = Option.map(HttpClientResponse.link(response, "next"), (next) => next.href)
    return [page, next] as const
  }),
)
```

## Retry And Rate Limits

Use `HttpClient.retryTransient(...)` for common transient HTTP failures: transport errors, timeouts, `408`, `429`, `500`, `502`, `503`, and `504`. A `Retry-After` header sets the minimum delay before the next attempt.

Use `HttpClient.timeout(duration)` (4.1.2; tagged `@since 4.1.0` but absent from that package) for a client-level deadline; `retryTransient` treats the timeout as transient. Order decides the budget: `timeout` before `retryTransient` bounds each attempt, after it bounds the whole retry loop. Body reads by callers are outside the timed client.

Use `HttpClient.withRateLimiter({ limiter, key, limit, window, times })` when the client should proactively pace requests and learn from rate-limit / `Retry-After` headers. `limiter` is the `RateLimiter.RateLimiter` service from `effect/persistence` (`RateLimiter.layer` over a store such as `RateLimiter.layerStoreMemory`). Always set `times`: `429` retries are unlimited by default.

Use `HttpClient.withCircuitBreaker({ breaker })` (4.0.7, `CircuitBreaker` from `effect/persistence`) to stop calling a failing origin. Apply it after `withRateLimiter` and `retryTransient`, so the breaker sees one outcome per call and an open circuit skips the retry loop.

Use operation-level `Effect.retry(...)` when retry depends on domain-specific typed errors, provider payloads, or idempotency rules. Read `SCHEDULING.md` for custom schedules and `retryAfterMs` typed-provider patterns.

## Raw Fetch Exception

Use raw `fetch` only when implementing a platform transport or adapting an API that cannot use Effect HttpClient.

If a temporary raw `fetch` boundary is unavoidable, keep it inside an adapter service and still use Effect boundary discipline.

```ts
const request = Effect.fn("Provider.request")(function* (input: RequestInput) {
  const response = yield* Effect.tryPromise({
    try: (signal) => fetch(input.url, { signal, headers: input.headers }),
    catch: (cause) => new ProviderError({ operation: "Provider.request", cause }),
  })

  if (!response.ok) {
    return yield* new ProviderRejected({ operation: "Provider.request", status: response.status })
  }

  const json = yield* Effect.tryPromise({
    try: () => response.json(),
    catch: (cause) => new ProviderError({ operation: "Provider.decodeJson", cause }),
  })

  return yield* Schema.decodeUnknownEffect(ResponseSchema)(json).pipe(
    Effect.mapError((cause) =>
      new ProviderError({ operation: "Provider.decodeResponse", cause }),
    ),
  )
})
```

Guidance:

- Prefer replacing this with Effect HttpClient before adding more behavior.
- Wire `AbortSignal` from `Effect.tryPromise` into `fetch` when raw fetch is unavoidable. Declare the parameter plainly (`(signal) => ...`); a rest or defaulted parameter receives no signal.
- Classify HTTP status before decoding successful payloads.
- Decode unknown response bodies with Schema at the boundary.
- Preserve provider evidence needed for diagnosis, but redact secrets and private payloads.
- Apply retry only for idempotent operations.
