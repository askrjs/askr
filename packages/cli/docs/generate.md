# OpenAPI client generation

```bash
askr generate ./openapi.yml --output ./src/generated/api
askr generate ./openapi.yml --output ./src/generated/api --check
askr generate ./openapi.yml --output ./src/generated/api --json
```

Generation accepts OpenAPI 3.0.x and 3.1.x JSON or YAML, bundles local and HTTPS
references, and publishes complete trees only to missing/empty directories or
directories carrying the CLI ownership manifest. `--check` performs no writes and fails for missing, extra, or stale
generated files.
A new run removes only files that the manifest of an earlier run lists. It stops,
naming them, when the directory holds other files or folders, so keep your own
code outside it. `.DS_Store`, `Thumbs.db`, `.gitkeep`, `.gitignore` and
`.gitattributes` are kept and ignored.
`--json` emits a single machine-readable success or error object.

Normal generation recovers an interrupted publication before checking output
ownership. The shared sibling record restores the original directory if it is
missing, or finishes cleanup after a completed publication; cleanup failure
never rolls back to a partly deleted backup. A failed stage write removes its
partial stage. If stage cleanup also fails, the error names the retained stage
and preserves both failures. A check-only invocation reports the observed state
without performing recovery. Symbolic-link outputs and filesystem errors other
than a missing path are rejected. See the [publication recovery boundary](ssg.md)
for process-termination checkpoints and limits.

Remote references use a DNS-pinned HTTPS connection for every root and redirect
hop. Cross-origin references require `--allow-ref-origin <https-origin>`.
`--ref-timeout-ms`, `--ref-max-bytes`, `--ref-max-depth`, and
`--ref-max-redirects` accept positive safe integers and bound remote reference
loading. Private, local, reserved, and mixed public/private DNS answers are
rejected.

Supported schemas include references, constants, enums, objects, arrays,
`oneOf`, `anyOf`, `allOf`, nullable 3.0 schemas, and 3.1 type arrays such as
`type: [string, 'null']`. Keywords such as `minLength`, `items` or `properties`
beside an array of one type and `null` apply to values that are not `null`. Beside
several other types, each such keyword has to fit all of them, so
`[string, integer, 'null']` with `minLength` is rejected. `enum` and `const` also
apply to `null`: it is accepted only when they list it. Path-level parameters are inherited and operation-level
parameters override matching `(name, in)` pairs. Path template declarations are
validated before code is written.

A schema that holds only annotations, such as `{}`, is typed as `unknown` and
accepts every value. A schema without `type` is otherwise accepted when it has
`$ref`, `oneOf`, `anyOf`, `allOf`, `enum` or `const`, is read as an array when it
has `items`, and as an object when it has `properties` or
`additionalProperties`. Other schemas without `type`, such as
`{ minLength: 1 }`, are rejected, as are empty `oneOf`, `anyOf` and `allOf`
lists.

`externalDocs` is accepted and does not change validation. Beside `oneOf`, a
`discriminator` picks the member. A referenced object member that takes any
string as `propertyName` accepts only the values that `mapping` gives it, and
otherwise its schema name; a nullable one also accepts `null`. A member that
limits the property with `const` or `enum`, or that is itself a union, decides by
its own schema. Members are narrowed only when each is a union, `null`, or an
object, possibly inheriting through `allOf`, whose property resolves to `const`,
`enum` or a string without other constraints. Generation stops when two members
could still accept the same value, for example when `propertyName` is optional,
and for a mapping to something that is not a member. Elsewhere `discriminator`
does not change validation.
`type: object` beside `allOf` rejects what is not an object. Content of type
`application/octet-stream` needs no schema and is typed as `ArrayBuffer`.

`unevaluatedProperties: false` is supported beside `allOf` on a schema with
`type: object`, which is what `askr openapi` writes for `schema.allOf` of objects
that reject unknown keys. The members are objects and further `allOf` schemas,
inline or referenced, and `oneOf` or `anyOf` of objects and `null` in which each
object sets `additionalProperties` or is a closing `allOf`. Other unions, `enum`
and `nullable: true` members are rejected. A key is accepted when one member declares it, or has
`additionalProperties` that accepts it. As with `schema.allOf` on the server, a
member with `additionalProperties: false`, such as a referenced component, does
not reject the keys of the other members. This is looser than JSON Schema, under
which such a member would reject them. `askr openapi` writes such members open,
so its documents do not depend on this, except for a closed object that you
wrote with `schema.raw()`.

## Client method names

The client method of an operation is its `operationId` when that is a JavaScript
identifier of ASCII letters, digits, `_` and `$`. Otherwise every character that
a JavaScript name cannot hold is removed and the letter after it is upper-cased:
`users.list` becomes `usersList`, and `get-user` becomes `getUser`. A name that
would start with a digit gets `_` in front. Generation stops, naming both ids,
when two of them give the same name, and when one gives no name.

When a schema has both declared properties and an `additionalProperties` schema,
TypeScript needs one index signature that fits all of them. The generated type
is the `additionalProperties` type itself when TypeScript finds that every
declared property fits it. Otherwise it also lists the declared property types,
and `undefined` for an optional property without `exactOptionalPropertyTypes`.
The validator still checks each declared property with its own schema and every
other property with `additionalProperties`.

In a recursive schema TypeScript may not be able to work that out, so `askr
generate` type-checks a document that refers to itself, with TypeScript 6.0 in
strict mode, and writes such a signature as the union of the
`additionalProperties` type and the property types. The check follows the
stricter TypeScript 6 rules, so a type may be written as a union that a newer
compiler would not need. Where no union resolves a signature, it is written as
it was and `askr generate` warns, naming the types. With
`exactOptionalPropertyTypes`, some recursive schemas still do not type-check or
reject a valid value, and where the compiler itself fails the output is left
unchecked. A long object type that would be written twice is declared once,
under a name that starts with `Shared$`.

Types are named after component schemas in PascalCase. A name with letters of
another script, or with no Latin letter, keeps all its letters. Operation types are named
after the `operationId`, such as `CreateUserBody`; one that would repeat a schema
name or another operation's type gets a numbered suffix (`CreateUserBody_2`).
Two component schemas whose PascalCase names are equal are rejected, as are
schemas that refer to themselves without an object or array in between.

A reference to part of a component schema, such as
`#/components/schemas/User/properties/name`, gets the type of that part. It uses
the component named after the part (`name`) when the two are identical.

A schema from another document is named after the last part of its reference.
If another schema already has that name, it gets a number (`User2`). The first one
that is identical to the root component of its name uses that component instead,
and any further copy is numbered.

## Formats

A `format` never stops generation. In OpenAPI 3.1 and JSON Schema it is an
annotation, so the generator checks the formats it knows and leaves the others
out.

| Schema              | `format`                                                             | Generated type        | Checked at run time         |
| ------------------- | -------------------------------------------------------------------- | --------------------- | --------------------------- |
| `string`            | `uuid`, `email`, `uri`, `uri-reference`, `date`, `date-time`, `byte` | `string`              | Yes                         |
| `string`            | `binary`                                                             | `string`              | Any string                  |
| `integer`, `number` | `int32`, `int64`, `float`, `double`                                  | `number`              | No range or precision check |
| Any                 | Any other                                                            | As without the format | No                          |

The body of an `application/octet-stream` response is an `ArrayBuffer`, with or
without a schema.

For each different format outside this table's first three rows, `askr generate`
prints one warning that names the first place where it occurs. The same applies
to `contentEncoding` and `contentMediaType`, which are not checked either.
Warnings go to standard error and the exit code stays 0. With `--json` they are
in the `warnings` array of the result instead, so standard output stays one JSON
value. A known format on another type, such as `int64` on a string, is ignored
without a warning. A checked format beside `$ref`, `oneOf`, `anyOf` or `allOf`
is not checked and gets a warning. Warnings escape control and direction
characters and shorten long names.

Branches of a `oneOf` that differ only in what is not checked, such as two
strings with the formats `ipv4` and `ipv6`, accept the same values. They are
validated as `anyOf`, because `oneOf` would reject every one of them. Branches are
compared through their references, exactly, also for recursive components.

`uri-reference` needs an `@askrjs/schema` release that implements it, which is
newer than 0.7.0. Update it together with the CLI.

Generated JSON clients require `@askrjs/fetch` and `@askrjs/schema` at runtime. The client validates JSON request bodies before transport and validates JSON success and error responses when decoding. Generation reports unsupported validation keywords at their schema pointers. Read-only and write-only properties follow the direction of use, including through component references.

Supported parameter locations are path, query, and header. Supported bodies and
responses are JSON, `+json`, text, URL-encoded forms, multipart forms, and binary
array buffers. Callbacks, webhooks, cookie parameters, response links, and
patterned `2XX` response keys are intentionally rejected with JSON-pointer
diagnostics because the current `@askrjs/fetch` descriptor contract has no
equivalent representation.

An operation needs a 2xx response. One that has none and answers with a 3xx
redirect, such as a sign-in or provider callback route, is left out of the
client: it is meant to be opened as a page, by a link or a form. A call with
`fetch` would follow the redirect and fail to decode the page it reached, also
when the request worked. One warning names the operations left out.

## Adapter groups

Set `x-adapter-group` on an operation to include it in a generated group
module. Group names use lowercase kebab case, start with a letter, and can
include digits, up to 252 characters total. Windows device names such as `con` and `com1` are reserved.
Use OpenAPI `tags` independently for documentation.

```yaml
paths:
  /stats/kv:
    get:
      operationId: getKvStats
      tags: [Stats, KV]
      x-adapter-group: stats
      responses:
        "204":
          description: No content
```

Import a group directly to bundle its endpoints and the runtime validators
they use.

```ts
import { createApiClient as createStatsClient } from "./generated/api/groups/stats";

const stats = createStatsClient({ baseUrl: "https://api.example.com" });
await stats.getKvStats();
```

The main generated entry still exports `api` and `createApiClient` with every
operation. Regenerate after renaming or removing groups to update the owned
output tree.

## Extra keys on open objects

For an object that accepts keys it does not declare, through
`additionalProperties: true` or by leaving it out, the generated type has no
index signature, because one would turn a misspelled property name into
`unknown` instead of an error. TypeScript therefore refuses an object literal
with an extra key, although the schema and the server accept it. To send one,
put the object in a variable first, which TypeScript does not check for extra
keys, or set `additionalProperties` to a schema so that the type gets an index
signature.

```ts
const body = { name: "Ada", nickname: "A" };
await client.createUser({ body });
```
