# Schema And Data Modeling

Use this when touching data models, DTOs, row schemas, wire contracts, brands, variants, optional fields, or decoders.

## Records

Default to `Schema.Struct(...)` plus a same-name `interface`.

```ts
export const User = Schema.Struct({
  id: UserId,
  name: Schema.NonEmptyString,
  email: Schema.optionalKey(Schema.String),
})

export interface User extends Schema.Schema.Type<typeof User> {}
```

Guidance:

- Add `.annotate({ identifier: "User" })` only when tooling consumes it: HTTP API, RPC, OpenAPI/JSON Schema, docs, diagnostics, or codegen.
- `schema.make(...)` and `schema.makeEffect(...)` both apply constructor defaults and validate; they differ in how failure surfaces.
- Use `schema.make(...)` where a throw is acceptable. It throws an `Error` with the generic message `"Schema validation failed"` and the issue in `cause`.
- Use `schema.makeEffect(...)` when construction failure should stay in the Effect error channel. It fails with a bare `SchemaIssue.Issue`, not the `SchemaError` the decode helpers use; map it to a domain error at the boundary.
- Decode unknown input at boundaries with `Schema.decodeUnknownEffect(...)` by default. It fails with `SchemaError`, whose `.message` is the formatted issue.
- When the input is already typed as the schema's encoded side, use the non-`Unknown` variants (`Schema.decodeEffect`, `Schema.encodeEffect`) instead of widening to `unknown`.
- Use `Schema.decodeUnknownSync(...)` only in scripts, tests, or startup paths where throwing is acceptable.
- Use `Schema.decodeUnknownOption(...)` only when mismatch details are intentionally discarded.
- Use `Schema.decodeUnknownResult(...)` for pure code that wants explicit success/failure without Effect; compose several pure steps with `Result.gen`.
- Data from outside the program (HTTP bodies, RPC payloads, storage rows, plugin/SDK values typed `unknown`) goes through a named Schema (`Schema.is`, `Schema.decodeUnknown*`), never a chain of `Predicate.*`/`in` checks. `Predicate.isString`/`isNumber`/`isObject`/... only narrow unions the program already typed, or serve generic value walkers.

## Field And Contract Reuse

Reuse fields directly when contracts are semantically related.

```ts
export const CreateUserInput = Schema.Struct({
  name: User.fields.name,
  email: User.fields.email,
})

export const StoredUser = User.pipe(
  Schema.fieldsAssign({
    createdAt: Schema.DateTimeUtcFromString,
  }),
)
```

Guidance:

- Use `.fields`, `Schema.fieldsAssign(...)`, and `.mapFields(...)` when contracts are genuinely related.
- Use `Schema.encodeKeys(...)` when decoded TypeScript names differ from encoded wire/storage keys and naming is the only difference.
- Keep explicit mapping when behavior, joins, validation, or domain translation is involved.
- Use `Schema.extendTo(...)` sparingly for decoded-only derived fields.
- Use field reuse to build small related contracts, not one oversized inheritance-by-schema object.

## Optionality And Defaults

- Use `Schema.optionalKey(...)` for absent JSON/storage keys.
- Use `Schema.optional(...)` only when explicit `undefined` is part of the contract.
- Use `Schema.NullOr`, `Schema.UndefinedOr`, or `Schema.NullishOr` only when nullish values are truly part of the encoded contract.
- Keep normalized defaulted values as required fields and apply defaults in constructors/decoding.
- Do not make domain values optional merely for construction convenience.

## Nominal Values

Brand a constrained schema for scalar IDs and value objects. If the project already has a schema-backed newtype helper, use it instead.

```ts
export const UserId = Schema.NonEmptyString.pipe(Schema.brand("UserId"))
export type UserId = typeof UserId.Type

const id = UserId.make("u1")
```

- Put constraints before `Schema.brand(...)`; the brand is type-only, so generated or rebuilt schemas need `brand` reapplied.
- Function signatures take the branded type (`(id: UserId) => ...`); only the boundary that decodes holds the raw `string`. This is what makes the one decode a proof.
- Use `Schema.fromBrand("UserId", UserIdBrand)` only when the project already models brands with `Brand` constructors; the identifier must equal the constructor's single brand key.
- Do not use `Schema.Opaque` for primitive newtypes; it is the object-model abstraction.

## Variants

```ts
type Step = Data.TaggedEnum<{
  Continue: { readonly cursor: number }
  Finished: { readonly count: number }
}>

export const Step = Data.taggedEnum<Step>()

const next = Step.Continue({ cursor: 10 })
const label = Step.$match(next, {
  Continue: ({ cursor }) => `continue at ${cursor}`,
  Finished: ({ count }) => `finished ${count}`,
})
```

```ts
export const Event = Schema.TaggedUnion({
  Started: { runId: RunId },
  Finished: { runId: RunId, result: Schema.Json },
})

export type Event = typeof Event.Type

const event = Event.cases.Started.make({ runId })
const label = Event.match(event, {
  Started: ({ runId }) => `started ${runId}`,
  Finished: ({ runId }) => `finished ${runId}`,
})
```

When to model an algebra, and when a boolean or literal is enough, is decided in `SKILL.md` (Algebra-First Modeling). The mechanics:

- Prefer a plain closed union with a named discriminator (e.g., `kind`) and an exhaustive `switch` for internal decisions; reach for `Data.TaggedEnum` when you need structural equality/hashing, and do not add a Schema solely for matching utilities.
- Use `Schema.TaggedStruct` for reusable variants that need runtime schema behavior.
- Use `Schema.TaggedUnion` when the union needs decoding, encoding, persistence, wire validation, JSON Schema derivation, or schema composition. It provides `.cases.X.make`, `.match`, and `.guards`.
- Prefer a principled split over forcing one representation everywhere: Data internally, Schema at boundaries.
- For custom discriminants, use a `Schema.Union` of `Schema.Struct({ kind: Schema.tag(...) })` members plus `Schema.toTaggedUnion("kind")`.
- If the encoded contract omits the discriminant, use `Schema.tagDefaultOmit(...)` deliberately.
- Avoid `Schema.Class` and `Schema.TaggedClass` for new data models. This is a house rule (`kit-effect/no-schema-class`); upstream docs model with `Schema.Class`.

## Principal Values And Statics

When one schema is the principal value and related constructors, IDs, refs, and pure queries are tightly attached, follow the project's `statics(...)`-style house pattern if the codebase has one.

Use this for one principal concept with facets such as `Message.Ref`, `Message.Id`, or `Message.mentionsUser(...)`.

Do not force this shape onto bags of co-equal concepts. A module such as `Channel` with `Ref`, `Message`, `Service`, and multiple errors is better as a namespace-bag barrel.

## Pure Parsing

Synchronous parsing and validation with no services stays out of `Effect`: `Result.gen` gives the same early-return generator style.

```ts
const parseWindow = (input: unknown): Result.Result<Window, InvalidWindow> =>
  Result.gen(function* () {
    const raw = yield* Schema.decodeUnknownResult(RawWindow)(input).pipe(
      Result.mapError((error) => new InvalidWindow({ reason: error.message })),
    )
    if (raw.end <= raw.start) return yield* Result.fail(new InvalidWindow({ reason: "end before start" }))
    return { start: raw.start, end: raw.end }
  })
```

## Errors

`Schema.TaggedError` is the explicit class exception for typed Effect errors. Instances are yieldable: inside `Effect.gen` / `Effect.fn`, fail with `return yield* new MyError(...)`, not `Effect.fail(new MyError(...))`.

The string argument is the runtime `_tag`, and it is namespaced (`kit-effect/require-namespaced-tag`). Match on the whole string.

```ts
export class PersistenceError extends Schema.TaggedError<PersistenceError>()(
  "UserRepo.PersistenceError",
  {
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {}

if (rows.length === 0) return yield* new NotFound({ id })

const user = yield* repo.get(id).pipe(
  Effect.catchTag("UserRepo.NotFound", () => Effect.succeed(anonymousUser)),
)
```

Guidance:

- Map infrastructure failures into domain-specific tagged errors at service boundaries.
- Include operation labels when they help diagnose adapter, persistence, provider, or transport failures.
- Use schema unions for public API or transport error surfaces.
- Use `Schema.Defect()` for `cause` fields that hold a thrown or rejected value; it accepts anything and encodes lossily for JSON boundaries. Use `Schema.ErrorInstance()` when the field only ever holds an `Error`. Both omit stack traces unless given `{ includeStack: true }`.
- Preserve interruption when catching broad causes at ingress, worker, or stream boundaries.
