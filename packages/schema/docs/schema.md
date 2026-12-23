# Schema language

Every declaration has two inseparable surfaces:

- `safeParse(value)` returns typed data or immutable, path-addressable issues.
- `safeParse(value, { maxIssues })` returns at most that many issues and stops
  looking for more. Whether it succeeds, and its data, do not change. An object
  keeps room for each later declared property, so the limited list is not always
  the start of the full one. A `schema.raw()` parser receives the options and can
  forward them to the schemas it uses; a parser that ignores them does its full
  work and has its issues cut to the limit.
- `jsonSchema` is a deeply frozen, deterministically ordered JSON Schema object.

Built-ins include strings and common formats, finite numbers and integers,
booleans, null, strict objects, arrays, records, enums, literals, optional and
nullable values, and `oneOf` / `anyOf` / `allOf` composition.

`optional(nullable(value))` and `nullable(optional(value))` both produce an
optional object property that accepts `null`; modifier order does not discard
optionality. `allOf` composes the recognized keys of strict object members and
rejects keys recognized by none of them. Its draft 2020-12 projection uses
`unevaluatedProperties: false` so standards-compliant validators enforce the
same contract as `safeParse()`. A member that is closed on its own, including a
nested `allOf` and a component registered with `createApi().schema()`, is
written open inside the `allOf`; the component itself stays closed. `allOf`
finds what a component reference names in its `target` property. One case
remains stricter in the document than in `safeParse()`: beside a
`schema.nullable` member, a validator rejects keys that the nullable object does
not declare. A `$ref` written with `schema.raw` is left as it is. When multiple members produce the same parsed
key, deeply equal values compose normally; differing values fail with a
`conflicting_value` issue at that key instead of being silently overwritten.
Only plain object results are merged. Array intersections retain arrays, and
opaque objects returned by a `raw()` parser retain their identity.

Constraints written into a built-in schema are executable. This includes
string length, pattern and supported formats; numeric bounds and multiples;
array size and uniqueness; and object size and additional-property schemas.
`multipleOf` compares the canonical decimal representations of the finite input
and divisor exactly, including exponent notation. For example, `300000000.3`
is a multiple of `0.3`, but `1000000000000001` is not a multiple of `10`.
Approximate computed values such as `0.1 + 0.2` (`0.30000000000000004`) are not
silently rounded to a multiple of `0.1`; applications must round them explicitly
when that is their intended policy.

The `email` format requires one `@` with text on both sides, a dot inside the
domain and no whitespace; internationalised addresses are accepted. It limits
the value to 254 characters, the longest address SMTP can carry, and projects
that limit as `maxLength`. Set `maxLength` to choose a different limit. A
`minLength` above 254 adds no default limit.

Strict objects keep the generic `Unknown key.` issue for unrelated keys. A
single insertion, deletion, substitution, or adjacent transposition from a
declared key adds a deterministic `Did you mean "key"?` suggestion.

`schema.raw(projection, safeParse)` supports specialized formats while keeping
the executable-schema invariant. The callback returns `{ success: true, data }` or `{ success: false, issues }`;
its type is `ReturnType<Schema<T>["safeParse"]>`.
There is intentionally no projection-only reference declaration.

Recursive declarations are not supported by the eager `object()`, `array()`,
record, wrapper, or combinator builders. An incomplete child schema throws a
purpose-built error with this guidance instead of an internal property-access
error. Use `schema.raw(projection, safeParse)` when manual recursive validation
is required. `raw()` does not discover recursion or synthesize `$ref` entries:
its `jsonSchema` is exactly the explicit projection supplied by the caller, so
a flat placeholder projection remains flat and does not describe the recursive
runtime structure.
