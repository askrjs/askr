# @askrjs/schema

[![CI](https://github.com/askrjs/askr/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/askrjs/askr/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/%40askrjs%2Fschema.svg)](https://www.npmjs.com/package/@askrjs/schema)

Executable, TypeScript-first schemas with deterministic OpenAPI 3.1 projection.
The same declaration validates runtime input through `safeParse()` and exposes
its deeply immutable documentation shape through `jsonSchema`.

```ts
import { schema, type InferSchema } from "@askrjs/schema";

const User = schema.object({
  id: schema.uuid(),
  name: schema.string({ minLength: 1 }),
  nickname: schema.optional(schema.string()),
});

type User = InferSchema<typeof User>;
const result = User.safeParse({ id: crypto.randomUUID(), name: "Ada" });
```

Validation failures contain stable path arrays, codes, and messages. Objects
reject undeclared keys by default; opt into additional keys with
`additionalProperties: true` or validate them with another schema.

Pass `safeParse(value, { maxIssues })` for untrusted input. Parsing stops once it
has that many issues instead of building one for every bad item or unknown key.
Success and data are the same with or without it.

`schema.object()` and `schema.record()` return `ObjectSchema`, the transport-safe
schema subtype used by action inputs, route search, and server operation inputs.
String formats are limited to the formats the runtime implements: `uuid`,
`email`, `uri`, `uri-reference` (RFC 3986), `date`, `date-time`, `byte` and
`binary`. Use
`schema.raw()` when an integration intentionally owns a custom format.

`schema.raw(projection, safeParse)` is the explicit extension seam. It requires an
executable parser so a documentation-only declaration cannot masquerade as a
runtime schema. Named component references are created by `@askrjs/server`
while retaining the original schema parser.

See [docs/schema.md](docs/schema.md) for the complete built-in vocabulary and
projection guarantees.

Constructor options, enum members and object declarations are snapshotted.
Counts must be non-negative integers, numeric limits finite, and `multipleOf`
positive. Empty combinators, duplicate enums and non-finite literals are
rejected during construction. Projections must be acyclic and no deeper than
256 nested containers; use JSON Schema `$ref` with `raw()` for manual recursion.
Declared maximum sizes reject oversized inputs before visiting their children.

## 0.5.0 preparation

See the [complete API decisions and migration](docs/0.5.0-api.md) and
[executed boundary evidence](docs/0.5.0-hardening.md). The manifest remains on
0.4.x until coordinated release qualification.

## Development

```sh
npm ci
npm run check
npm run pack:check
```

The package uses Vite Plus and publishes ESM JavaScript and declarations from
`dist/`, plus its changelog and contract/migration documentation.
