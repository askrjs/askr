/** A frozen, deterministic JSON Schema (draft 2020-12) object produced by a {@link Schema}. */
export type JsonSchema = Readonly<Record<string, unknown>>;

/** A single validation failure produced by {@link Schema.safeParse}. */
export interface Issue {
  /** Location of the offending value, as a sequence of object keys and/or array indices. */
  readonly path: readonly (string | number)[];
  /** Human-readable description of the failure. */
  readonly message: string;
  /** Stable machine-readable failure code, e.g. `"invalid_type"` or `"too_small"`. */
  readonly code: string;
}

/** The outcome of parsing a value: either the validated data, or the list of issues found. */
export type SafeParseResult<T> =
  | { readonly success: true; readonly data: T }
  | { readonly success: false; readonly issues: readonly Issue[] };

/** Options for {@link Schema.safeParse}. */
export interface ParseOptions {
  /**
   * The most issues a failed parse returns. Parsing stops looking for more once
   * it has this many, so use it to bound the work spent on untrusted input.
   * Whether the parse succeeds, and its data, do not change. Without it every
   * issue is returned.
   */
  readonly maxIssues?: number;
}

/** An executable schema: carries its JSON Schema projection and a runtime parser. */
export interface Schema<T = unknown> {
  /** The deterministic JSON Schema (draft 2020-12) projection of this schema. */
  readonly jsonSchema: JsonSchema;
  /** Phantom type marker only; never set at runtime. */
  readonly __type?: T;
  /** Validates `value`, returning either the parsed data or a list of issues. */
  safeParse(value: unknown, options?: ParseOptions): SafeParseResult<T>;
  /**
   * The schema that this one is a reference to, when `jsonSchema` is only a
   * `$ref`. `createApi().schema()` of `@askrjs/server` sets it. `schema.allOf`
   * reads it to write a member that is closed on its own open, so that the
   * whole can be closed instead. `optional` keeps it, because its JSON Schema
   * stays the reference. `nullable` and other builders do not.
   */
  readonly target?: Schema;
}

/** An executable schema whose successful value is always a plain object. */
export interface ObjectSchema<
  T extends Record<string, unknown> = Record<string, unknown>,
> extends Schema<T> {
  readonly kind: "object";
}

/** A {@link Schema} produced by {@link schema.optional} that permits `undefined` values. */
export interface OptionalSchema<T> extends Schema<T | undefined> {
  readonly __optional: true;
}

type NullableSchema<T extends Schema> =
  T extends OptionalSchema<infer Value>
    ? OptionalSchema<Value | null>
    : Schema<InferSchema<T> | null>;

/** Infers the parsed value type of a {@link Schema}. */
export type InferSchema<T> = T extends Schema<infer Value> ? Value : never;

type CommonOptions = {
  description?: string;
  title?: string;
  examples?: readonly unknown[];
  default?: unknown;
  deprecated?: boolean;
  readOnly?: boolean;
  writeOnly?: boolean;
};
/** Supported `format` values for {@link schema.string} and its format-specific shorthands. */
export type StringFormat =
  | "uuid"
  | "email"
  | "uri"
  | "uri-reference"
  | "date"
  | "date-time"
  | "byte"
  | "binary";
type StringOptions = CommonOptions & {
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: StringFormat;
};
type NumberOptions = CommonOptions & {
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  multipleOf?: number;
};
type ArrayOptions = CommonOptions & {
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
};
type ObjectOptions = CommonOptions & {
  additionalProperties?: boolean | Schema;
  minProperties?: number;
  maxProperties?: number;
};
type OptionalKeys<T extends Record<string, Schema>> = {
  [K in keyof T]-?: T[K] extends OptionalSchema<unknown> ? K : never;
}[keyof T];
type ObjectValue<T extends Record<string, Schema>> = {
  [K in Exclude<keyof T, OptionalKeys<T>>]: InferSchema<T[K]>;
} & {
  [K in OptionalKeys<T>]?: Exclude<InferSchema<T[K]>, undefined>;
};
type UnionToIntersection<T> = (T extends unknown ? (value: T) => void : never) extends (
  value: infer Value,
) => void
  ? Value
  : never;

const optionalSchemas = new WeakSet<object>();

function immutableProjection(value: unknown, active = new Set<object>(), depth = 0): unknown {
  if (!value || typeof value !== "object") return value;
  if (depth > 256) throw new TypeError("JSON Schema projection depth must not exceed 256.");
  if (active.has(value))
    throw new TypeError(
      "JSON Schema projection must be acyclic. Use $ref for recursive projections.",
    );
  active.add(value);
  try {
    if (Array.isArray(value))
      return Object.freeze(value.map((item) => immutableProjection(item, active, depth + 1)));
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, immutableProjection(item, active, depth + 1)] as const);
    return Object.freeze(Object.fromEntries(entries));
  } finally {
    active.delete(value);
  }
}

function finiteConstraints(
  options: Record<string, unknown>,
  keys: readonly string[],
  builder: string,
  count = false,
): void {
  for (const key of keys) {
    const value = options[key];
    if (
      value !== undefined &&
      (typeof value !== "number" ||
        !Number.isFinite(value) ||
        (count && (!Number.isInteger(value) || value < 0)))
    )
      throw new TypeError(
        `${builder} ${key} must be ${count ? "a non-negative integer" : "a finite number"}.`,
      );
  }
}

function finiteLiteral(value: unknown, builder: string, nullable = false): void {
  if (
    typeof value === "string" ||
    typeof value === "boolean" ||
    (nullable && value === null) ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return;
  throw new TypeError(
    `${builder} values must be ${nullable ? "null, " : ""}strings, booleans, or finite numbers.`,
  );
}

function issue(path: readonly (string | number)[], code: string, message: string): Issue {
  return Object.freeze({ path: Object.freeze([...path]), code, message });
}

function bad<T>(issues: readonly Issue[]): SafeParseResult<T> {
  return Object.freeze({ success: false, issues: Object.freeze([...issues]) });
}

/** A child that fails without saying why must still fail its parent. */
function childIssues(issues: readonly Issue[]): readonly Issue[] {
  return issues.length ? issues : [issue([], "invalid_value", "Invalid value.")];
}

// Appends one at a time: spreading a long list into push() overflows the call stack.
function appendIssues(
  target: Issue[],
  source: readonly Issue[],
  prefix: readonly (string | number)[],
  limit: number,
): void {
  for (const entry of childIssues(source)) {
    if (target.length >= limit) return;
    target.push(issue([...prefix, ...entry.path], entry.code, entry.message));
  }
}

function issueLimit(options: ParseOptions | undefined): number {
  return Math.max(1, options?.maxIssues ?? Infinity);
}

function within(limit: number): ParseOptions | undefined {
  return limit === Infinity ? undefined : { maxIssues: limit };
}

// A union only needs to know whether a member matched.
const firstIssueOnly: ParseOptions = Object.freeze({ maxIssues: 1 });

function failed<T>(issues: readonly Issue[], limit: number): SafeParseResult<T> {
  return bad<T>(issues.length > limit ? issues.slice(0, limit) : issues);
}

function ok<T>(data: T): SafeParseResult<T> {
  return Object.freeze({ success: true, data });
}

type Parser<T> = (
  value: unknown,
  path: readonly (string | number)[],
  options?: ParseOptions,
) => SafeParseResult<T>;

// A suggestion costs a comparison with every declared key, and input can carry any
// number of unknown ones, at any depth. One parse shares this many.
const maxSuggestions = 100;

/** What is left of them, or undefined outside a parse. Parsing is synchronous. */
let suggestionsLeft: number | undefined;

function takeSuggestion(): boolean {
  return suggestionsLeft === undefined || suggestionsLeft-- > 0;
}

/** Parses to see whether a value matches: the issues are dropped, so none needs a suggestion. */
function unreported<T>(parse: () => T): T {
  const left = suggestionsLeft;
  suggestionsLeft = 0;
  try {
    return parse();
  } finally {
    suggestionsLeft = left;
  }
}

function make<T>(jsonSchema: Record<string, unknown>, parse: Parser<T>): Schema<T> {
  const result = {
    jsonSchema: immutableProjection({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      ...jsonSchema,
    }) as JsonSchema,
    safeParse: (value: unknown, options?: ParseOptions) => {
      // A nested schema shares what the outermost one started with.
      if (suggestionsLeft !== undefined) return parse(value, [], options);
      suggestionsLeft = maxSuggestions;
      try {
        return parse(value, [], options);
      } finally {
        suggestionsLeft = undefined;
      }
    },
  } satisfies Schema<T>;
  return Object.freeze(result);
}

function makeObject<T extends Record<string, unknown>>(
  jsonSchema: Record<string, unknown>,
  parse: Parser<T>,
): ObjectSchema<T> {
  const value = make(jsonSchema, parse);
  return Object.freeze({ ...value, kind: "object" as const });
}

function isCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1]!;
}

function isDateTime(value: string): boolean {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|[+-](\d{2}):(\d{2}))$/.exec(
      value,
    );
  if (!match) return false;
  const [year, month, day, hour, minute, second, offsetHour, offsetMinute] = match
    .slice(1)
    .map((part) => (part === undefined ? undefined : Number(part)));
  return (
    isCalendarDate(year!, month!, day!) &&
    hour! <= 23 &&
    minute! <= 59 &&
    second! <= 60 &&
    (offsetHour === undefined || offsetHour <= 23) &&
    (offsetMinute === undefined || offsetMinute <= 59)
  );
}

// The longest address SMTP can carry (RFC 5321).
const maxEmailLength = 254;

// One "@" with text on both sides, a dot inside the domain and no whitespace.
// Each step is a single pass, so the cost stays linear in the length of the value.
function isEmail(value: string): boolean {
  const at = value.indexOf("@");
  return (
    at > 0 &&
    at === value.lastIndexOf("@") &&
    !/\s/.test(value) &&
    value.slice(at + 2, -1).includes(".")
  );
}

// Every test below is one pass over the value: no expression here can go back.
const uriCharacters = /^[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]*$/;
const brokenEscape = /%(?![0-9A-Fa-f]{2})/;

/** Splits at the first `separator`; the second part is undefined without one. */
function splitAt(value: string, separator: string): [string, string | undefined] {
  const at = value.indexOf(separator);
  return at < 0 ? [value, undefined] : [value.slice(0, at), value.slice(at + 1)];
}

/** RFC 3986 section 3.2: `[userinfo@]host[:port]`. */
function isUriAuthority(authority: string): boolean {
  const at = authority.indexOf("@");
  if (/[[\]]/.test(authority.slice(0, at + 1))) return false;
  const rest = authority.slice(at + 1);
  if (!rest.startsWith("[")) {
    const [host, port = ""] = splitAt(rest, ":");
    return !/[@[\]]/.test(host) && /^\d*$/.test(port);
  }
  const end = rest.indexOf("]");
  if (end < 0 || !/^(?::\d*)?$/.test(rest.slice(end + 1))) return false;
  const literal = rest.slice(1, end);
  if (/^v[0-9A-F]+\.[A-Za-z0-9._~!$&'()*+,;=:-]+$/i.test(literal)) return true;
  return /^[0-9A-Fa-f:.]+$/.test(literal) && URL.canParse(`http://[${literal}]`);
}

/** RFC 3986 section 4.1: a URI, or a reference relative to one. */
function isUriReference(value: string): boolean {
  if (!uriCharacters.test(value) || brokenEscape.test(value)) return false;
  const [beforeFragment, fragment = ""] = splitAt(value, "#");
  if (/[#[\]]/.test(fragment)) return false;
  const [hierarchy, query = ""] = splitAt(beforeFragment, "?");
  if (/[[\]]/.test(query)) return false;
  let path = hierarchy;
  // A colon in the first segment ends a scheme.
  const colon = path.indexOf(":");
  const slash = path.indexOf("/");
  if (colon >= 0 && (slash < 0 || colon < slash)) {
    if (!/^[A-Za-z][A-Za-z0-9+.-]*$/.test(path.slice(0, colon))) return false;
    path = path.slice(colon + 1);
  }
  if (path.startsWith("//")) {
    const end = path.indexOf("/", 2);
    if (!isUriAuthority(path.slice(2, end < 0 ? path.length : end))) return false;
    path = end < 0 ? "" : path.slice(end);
  }
  return !/[[\]]/.test(path);
}

function stringFormat(format: string | undefined, value: string): boolean {
  if (!format || format === "binary") return true;
  if (format === "uuid") {
    if (
      value === "00000000-0000-0000-0000-000000000000" ||
      /^ffffffff-ffff-ffff-ffff-ffffffffffff$/i.test(value)
    )
      return true;
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
  }
  if (format === "email") return isEmail(value);
  if (format === "uri") {
    try {
      const parsed = new URL(value);
      return Boolean(parsed.protocol);
    } catch {
      return false;
    }
  }
  if (format === "uri-reference") return isUriReference(value);
  if (format === "date") {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return false;
    return isCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]));
  }
  if (format === "date-time") return isDateTime(value);
  if (format === "byte")
    return /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value);
  return true;
}

// With the `u` flag, as validators of the published JSON Schema read it.
function compilePattern(pattern: string): RegExp {
  try {
    return new RegExp(pattern, "u");
  } catch (error) {
    throw new SyntaxError(
      `schema.string pattern ${JSON.stringify(pattern)} is not a valid regular expression with the u flag: ${(error as Error).message}`,
      { cause: error },
    );
  }
}

function string(options: StringOptions = {}): Schema<string> {
  options = { ...options };
  finiteConstraints(options, ["minLength", "maxLength"], "schema.string", true);
  // A minimum above the default means the author expects longer values, so add no limit.
  if (options.format === "email" && (options.minLength ?? 0) <= maxEmailLength)
    options.maxLength ??= maxEmailLength;
  if (options.pattern !== undefined && typeof options.pattern !== "string")
    throw new TypeError("schema.string pattern must be a string regular expression.");
  const supportedFormats = new Set<StringFormat>([
    "uuid",
    "email",
    "uri",
    "uri-reference",
    "date",
    "date-time",
    "byte",
    "binary",
  ]);
  if (options.format !== undefined && !supportedFormats.has(options.format)) {
    throw new Error(
      `Unsupported string format: ${String(options.format)}. Use schema.raw() for custom formats.`,
    );
  }
  const expression = options.pattern === undefined ? undefined : compilePattern(options.pattern);
  return make({ type: "string", ...options }, (value, path) => {
    if (typeof value !== "string") return bad([issue(path, "invalid_type", "Expected string.")]);
    // A code point is at most two UTF-16 units, so a value this long is over both
    // limits and can be rejected without counting it.
    if (
      options.maxLength !== undefined &&
      value.length > 2 * Math.max(options.maxLength, options.minLength ?? 0)
    ) {
      return bad([issue(path, "too_big", `Expected at most ${options.maxLength} characters.`)]);
    }
    const length = [...value].length;
    if (options.minLength !== undefined && length < options.minLength) {
      return bad([issue(path, "too_small", `Expected at least ${options.minLength} characters.`)]);
    }
    if (options.maxLength !== undefined && length > options.maxLength) {
      return bad([issue(path, "too_big", `Expected at most ${options.maxLength} characters.`)]);
    }
    if (expression && !expression.test(value)) {
      return bad([issue(path, "invalid_string", "String does not match the required pattern.")]);
    }
    if (!stringFormat(options.format, value)) {
      return bad([issue(path, "invalid_string", `Expected ${options.format}.`)]);
    }
    return ok(value);
  });
}

function decimalParts(value: number): { coefficient: bigint; exponent: number } {
  const [significand, exponent = "0"] = Math.abs(value).toString().split("e");
  const [whole, fraction = ""] = significand!.split(".");
  return {
    coefficient: BigInt(`${whole}${fraction}`),
    exponent: Number(exponent) - fraction.length,
  };
}

function isMultipleOf(value: number, divisor: number): boolean {
  // Compare canonical JSON decimals without rounded, overflowing or underflowing quotients.
  const left = decimalParts(value);
  const right = decimalParts(divisor);
  const exponent = left.exponent - right.exponent;
  return exponent >= 0
    ? (left.coefficient * 10n ** BigInt(exponent)) % right.coefficient === 0n
    : left.coefficient % (right.coefficient * 10n ** BigInt(-exponent)) === 0n;
}

function numeric(type: "number" | "integer", options: NumberOptions = {}): Schema<number> {
  options = { ...options };
  finiteConstraints(
    options,
    ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"],
    `schema.${type}`,
  );
  if (
    options.multipleOf !== undefined &&
    (!Number.isFinite(options.multipleOf) || options.multipleOf <= 0)
  )
    throw new TypeError(`schema.${type} multipleOf must be a positive finite number.`);
  return make({ type, ...options }, (value, path) => {
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      (type === "integer" && !Number.isInteger(value))
    ) {
      return bad([issue(path, "invalid_type", `Expected ${type}.`)]);
    }
    if (options.minimum !== undefined && value < options.minimum) {
      return bad([issue(path, "too_small", `Expected at least ${options.minimum}.`)]);
    }
    if (options.maximum !== undefined && value > options.maximum) {
      return bad([issue(path, "too_big", `Expected at most ${options.maximum}.`)]);
    }
    if (options.exclusiveMinimum !== undefined && value <= options.exclusiveMinimum) {
      return bad([issue(path, "too_small", `Expected greater than ${options.exclusiveMinimum}.`)]);
    }
    if (options.exclusiveMaximum !== undefined && value >= options.exclusiveMaximum) {
      return bad([issue(path, "too_big", `Expected less than ${options.exclusiveMaximum}.`)]);
    }
    if (options.multipleOf !== undefined && !isMultipleOf(value, options.multipleOf)) {
      return bad([issue(path, "not_multiple", `Expected a multiple of ${options.multipleOf}.`)]);
    }
    return ok(value);
  });
}

const maxCanonicalizationDepth = 100;

class CanonicalizationBoundaryError extends Error {}

function stableValue(value: unknown, activePath: Set<object> = new Set(), depth = 0): string {
  // Quoted, a string cannot pass for the delimiters and tags around it.
  if (typeof value === "string") return JSON.stringify(value);
  if (!value || typeof value !== "object") return `${typeof value}:${String(value)}`;
  // A date keeps its time out of reach of its properties.
  if (value instanceof Date) return `date:${value.getTime()}`;
  if (depth > maxCanonicalizationDepth)
    throw new CanonicalizationBoundaryError("Canonicalization depth exceeded.");
  if (activePath.has(value)) throw new CanonicalizationBoundaryError("Cyclic value.");
  activePath.add(value);
  try {
    if (Array.isArray(value)) {
      // Unlike map(), Array.from() reads a hole, as the undefined that parsing sees.
      return `[${Array.from(value, (item) => stableValue(item, activePath, depth + 1)).join(",")}]`;
    }
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableValue(item, activePath, depth + 1)}`)
      .join(",")}}`;
  } finally {
    activePath.delete(value);
  }
}

function hasRepeatedItem(values: readonly unknown[]): boolean {
  const seen = new Set<string>();
  for (const value of values) {
    const stable = stableValue(value);
    if (seen.has(stable)) return true;
    seen.add(stable);
  }
  return false;
}

function parsedValuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  try {
    return stableValue(left) === stableValue(right);
  } catch {
    return false;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canonicalProjectionArray<T>(values: readonly T[]): T[] {
  return [...values].sort((left, right) => {
    const leftKey = JSON.stringify(left);
    const rightKey = JSON.stringify(right);
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
}

const incompleteChildGuidance =
  "Recursive schemas are not supported by eager builders. Use schema.raw() for manual recursive validation and supply an explicit JSON Schema projection.";

function childSchema(value: unknown, location: string): Schema {
  if (
    !value ||
    typeof value !== "object" ||
    !("jsonSchema" in value) ||
    !value.jsonSchema ||
    typeof value.jsonSchema !== "object" ||
    !("safeParse" in value) ||
    typeof value.safeParse !== "function"
  ) {
    throw new Error(`Invalid child schema at ${location}. ${incompleteChildGuidance}`);
  }
  return value as Schema;
}

function childSchemas<T extends readonly Schema[]>(values: T, builder: string): T {
  if (values.length === 0) throw new TypeError(`schema.${builder} requires at least one schema.`);
  return values.map((value, index) =>
    childSchema(value, `schema.${builder}(values[${index}])`),
  ) as unknown as T;
}

/**
 * The built projections that reject the keys they do not declare: strict objects
 * and `allOf`s of them. A hand-written schema is not one, because its parser
 * decides for itself what it accepts.
 */
const closedProjections = new WeakSet<object>();

/**
 * The form of a member that leaves unknown keys to the enclosing `allOf`, or
 * undefined if the member is not closed on its own. A union stays as it is,
 * because it does not report the keys that its branches reject.
 */
function openMember(member: Schema): Record<string, unknown> | undefined {
  let named = member;
  const seen = new Set<Schema>();
  while (named.target && !seen.has(named)) {
    seen.add(named);
    named = named.target;
  }
  const projection = named.jsonSchema;
  // The parser also tells for an object built by another copy of this package.
  const closed =
    closedProjections.has(projection) ||
    (projection.additionalProperties === false && strictObjectOf(named) !== undefined);
  if (!closed) return undefined;
  const {
    additionalProperties: _additionalProperties,
    unevaluatedProperties: _unevaluatedProperties,
    ...open
  } = projection;
  // An `allOf` gets `type: "object"` from its members.
  if (open.allOf) delete (open as Record<string, unknown>).type;
  return open;
}

function allOfSchema<T>(values: readonly Schema[], parse: Parser<T>): Schema<T> {
  let closes = false;
  const projections = values.map((value) => {
    const open = openMember(value);
    if (!open) return value.jsonSchema;
    closes = true;
    return open;
  });
  const result = make<T>(
    {
      ...(closes ? { type: "object" } : {}),
      allOf: canonicalProjectionArray(projections),
      ...(closes ? { unevaluatedProperties: false } : {}),
    },
    parse,
  );
  if (closes) closedProjections.add(result.jsonSchema);
  return result;
}

function isOneEditAway(left: string, right: string): boolean {
  // One edit changes the length by at most one code point, which is two UTF-16 units.
  // This skips splitting a long key that cannot match.
  if (Math.abs(left.length - right.length) > 2) return false;
  const leftCharacters = [...left];
  const rightCharacters = [...right];
  const lengthDifference = leftCharacters.length - rightCharacters.length;
  if (Math.abs(lengthDifference) > 1) return false;

  if (lengthDifference === 0) {
    const mismatches: number[] = [];
    for (let index = 0; index < leftCharacters.length; index++) {
      if (leftCharacters[index] !== rightCharacters[index]) mismatches.push(index);
      if (mismatches.length > 2) return false;
    }
    if (mismatches.length === 1) return true;
    if (mismatches.length !== 2) return false;
    const [first, second] = mismatches;
    return (
      second === first! + 1 &&
      leftCharacters[first!] === rightCharacters[second!] &&
      leftCharacters[second!] === rightCharacters[first!]
    );
  }

  const shorter = lengthDifference < 0 ? leftCharacters : rightCharacters;
  const longer = lengthDifference < 0 ? rightCharacters : leftCharacters;
  let shorterIndex = 0;
  let longerIndex = 0;
  let skipped = false;
  while (shorterIndex < shorter.length && longerIndex < longer.length) {
    if (shorter[shorterIndex] === longer[longerIndex]) {
      shorterIndex++;
      longerIndex++;
      continue;
    }
    if (skipped) return false;
    skipped = true;
    longerIndex++;
  }
  return true;
}

function suggestedObjectKey(key: string, declaredKeys: readonly string[]): string | undefined {
  return declaredKeys.find((candidate) => isOneEditAway(key, candidate));
}

// Carried by the parser of an object that rejects unknown keys, so `allOf` can
// ask which keys it knows instead of having it build an issue for every other
// one. On the parser, not the schema: replacing `safeParse` must drop it, and a
// wrapper that keeps the parser's properties keeps it.
const strictObject = Symbol.for("@askrjs/schema.strictObject");

interface StrictObject {
  /** Parses without reporting unknown keys, though they still fail the parse. */
  parse(value: unknown, limit: number): SafeParseResult<unknown>;
  /** Whether `parse` gets as far as the unknown keys of `value`. */
  checksKeys(value: unknown): boolean;
  knows(key: string): boolean;
  // Optional: another copy of this package calls it with the key alone.
  unknownKey(key: string, suggest?: boolean): Issue;
}

function strictObjectOf(value: Schema): StrictObject | undefined {
  return (value.safeParse as { [strictObject]?: StrictObject })[strictObject];
}

function object<T extends Record<string, Schema>>(
  properties: T,
  options: ObjectOptions = {},
): ObjectSchema<ObjectValue<T>> {
  properties = { ...properties };
  options = { ...options };
  finiteConstraints(options, ["minProperties", "maxProperties"], "schema.object", true);
  const propertyEntries = Object.entries(properties).map(
    ([key, value]) => [key, childSchema(value, `schema.object(properties.${key})`)] as const,
  );
  const declaredKeys = propertyEntries.map(([key]) => key).sort();
  const required = propertyEntries
    .filter(([, value]) => !optionalSchemas.has(value))
    .map(([key]) => key)
    .sort();
  const schemaProperties = Object.fromEntries(
    propertyEntries.map(([key, value]) => [key, value.jsonSchema]),
  );
  const { additionalProperties, ...rest } = options;
  const additional =
    additionalProperties === undefined || typeof additionalProperties === "boolean"
      ? additionalProperties
      : childSchema(additionalProperties, "schema.object(options.additionalProperties)");
  const unknownKey = (path: readonly (string | number)[], key: string, suggest = true): Issue => {
    const suggestion = suggest ? suggestedObjectKey(key, declaredKeys) : undefined;
    return issue(
      [...path, key],
      "unrecognized_key",
      suggestion ? `Unknown key. Did you mean ${JSON.stringify(suggestion)}?` : "Unknown key.",
    );
  };
  const parse = (
    value: unknown,
    path: readonly (string | number)[],
    limit: number,
    reportUnknown: boolean,
  ): SafeParseResult<ObjectValue<T>> => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return bad([issue(path, "invalid_type", "Expected object.")]);
    }
    const input = value as Record<string, unknown>;
    const keys = Object.keys(input);
    const output: Record<string, unknown> = {};
    const issues: Issue[] = [];
    const hasOwn = (target: object, key: PropertyKey): boolean =>
      Object.prototype.hasOwnProperty.call(target, key);
    const defineOutput = (key: string, entry: unknown): void => {
      Object.defineProperty(output, key, {
        configurable: true,
        enumerable: true,
        value: entry,
        writable: true,
      });
    };
    if (options.minProperties !== undefined && keys.length < options.minProperties) {
      issues.push(
        issue(path, "too_small", `Expected at least ${options.minProperties} properties.`),
      );
    }
    if (options.maxProperties !== undefined && keys.length > options.maxProperties) {
      return bad([issue(path, "too_big", `Expected at most ${options.maxProperties} properties.`)]);
    }
    for (const [index, [key, child]] of propertyEntries.entries()) {
      if (issues.length >= limit) break;
      if (!hasOwn(input, key)) {
        if (!optionalSchemas.has(child))
          issues.push(issue([...path, key], "required", "Required."));
        continue;
      }
      // Leave room for an issue from each later property, so one property
      // with many issues does not hide the others.
      const room = Math.max(1, limit - issues.length - (propertyEntries.length - index - 1));
      const result = child.safeParse(input[key], within(room));
      if (result.success) {
        if (result.data !== undefined) defineOutput(key, result.data);
      } else {
        appendIssues(issues, result.issues, [...path, key], issues.length + room);
      }
    }
    let skipped = false;
    for (const key of keys) {
      if (issues.length >= limit) break;
      if (hasOwn(properties, key)) continue;
      if (additional === true) defineOutput(key, input[key]);
      else if (additional && typeof additional !== "boolean") {
        const result = additional.safeParse(input[key], within(limit - issues.length));
        if (result.success) defineOutput(key, result.data);
        else appendIssues(issues, result.issues, [...path, key], limit);
      } else if (reportUnknown) {
        issues.push(unknownKey(path, key, takeSuggestion()));
      } else {
        skipped = true;
        break;
      }
    }
    return issues.length || skipped ? failed(issues, limit) : ok(output as ObjectValue<T>);
  };
  const result = makeObject<ObjectValue<T>>(
    {
      type: "object",
      ...rest,
      properties: schemaProperties,
      ...(required.length ? { required } : {}),
      additionalProperties:
        additional === undefined
          ? false
          : typeof additional === "boolean"
            ? additional
            : additional.jsonSchema,
    },
    (value, path, options) => parse(value, path, issueLimit(options), true),
  );
  if (additional === undefined || additional === false) {
    Object.assign(result.safeParse, {
      [strictObject]: {
        parse: (value, limit) => parse(value, [], limit, false),
        checksKeys: (value) =>
          value !== null &&
          typeof value === "object" &&
          !Array.isArray(value) &&
          (options.maxProperties === undefined ||
            Object.keys(value).length <= options.maxProperties),
        knows: (key) => Object.prototype.hasOwnProperty.call(properties, key),
        unknownKey: (key, suggest) => unknownKey([], key, suggest),
      } satisfies StrictObject,
    });
  }
  if (additional === undefined || additional === false) closedProjections.add(result.jsonSchema);
  return result;
}

function array<T>(items: Schema<T>, options: ArrayOptions = {}): Schema<T[]> {
  options = { ...options };
  finiteConstraints(options, ["minItems", "maxItems"], "schema.array", true);
  const itemSchema = childSchema(items, "schema.array(items)") as Schema<T>;
  const parse: Parser<T[]> = (value, path, parseOptions) => {
    if (!Array.isArray(value)) return bad([issue(path, "invalid_type", "Expected array.")]);
    const limit = issueLimit(parseOptions);
    const output: T[] = [];
    const issues: Issue[] = [];
    if (options.minItems !== undefined && value.length < options.minItems) {
      issues.push(issue(path, "too_small", `Expected at least ${options.minItems} items.`));
    }
    if (options.maxItems !== undefined && value.length > options.maxItems) {
      return bad([issue(path, "too_big", `Expected at most ${options.maxItems} items.`)]);
    }
    // Comparing reads every item, so it is skipped when no further issue is wanted.
    if (options.uniqueItems && issues.length < limit) {
      try {
        if (hasRepeatedItem(value)) {
          issues.push(issue(path, "not_unique", "Expected unique items."));
        }
      } catch (error) {
        if (!(error instanceof CanonicalizationBoundaryError)) throw error;
        issues.push(
          issue(
            path,
            "invalid_value",
            `Expected unique items with acyclic values no deeper than ${maxCanonicalizationDepth} levels.`,
          ),
        );
      }
    }
    const length = value.length;
    for (let index = 0; index < length && issues.length < limit; index++) {
      const entry = Object.prototype.hasOwnProperty.call(value, index) ? value[index] : undefined;
      const result = itemSchema.safeParse(entry, within(limit - issues.length));
      if (result.success) output.push(result.data);
      else appendIssues(issues, result.issues, [...path, index], limit);
    }
    return issues.length ? failed(issues, limit) : ok(output);
  };
  return make({ type: "array", ...options, items: itemSchema.jsonSchema }, parse);
}

/**
 * The public schema builder namespace: create executable schemas whose {@link Schema.safeParse}
 * validates a value and whose `jsonSchema` field is a deterministic JSON Schema (draft 2020-12)
 * projection suitable for OpenAPI documents.
 *
 * @example
 * const user = schema.object({ id: schema.uuid(), name: schema.string({ minLength: 1 }) });
 * const result = user.safeParse({ id: "...", name: "Ada" });
 */
export const schema = Object.freeze({
  /** Creates a schema for strings, with optional length, pattern, and format constraints. */
  string,
  /** Shorthand for `schema.string({ format: "uuid" })`. */
  uuid: (options: StringOptions = {}) => string({ ...options, format: "uuid" }),
  /** Shorthand for `schema.string({ format: "email" })`. */
  email: (options: StringOptions = {}) => string({ ...options, format: "email" }),
  /** Shorthand for `schema.string({ format: "uri" })`. */
  uri: (options: StringOptions = {}) => string({ ...options, format: "uri" }),
  /** Shorthand for `schema.string({ format: "date" })`. */
  date: (options: StringOptions = {}) => string({ ...options, format: "date" }),
  /** Shorthand for `schema.string({ format: "date-time" })`. */
  dateTime: (options: StringOptions = {}) => string({ ...options, format: "date-time" }),
  /** Shorthand for `schema.string({ format: "byte" })` (base64-encoded string). */
  byte: (options: StringOptions = {}) => string({ ...options, format: "byte" }),
  /** Shorthand for `schema.string({ format: "binary" })`. */
  binary: (options: StringOptions = {}) => string({ ...options, format: "binary" }),
  /** Creates a schema for finite numbers, with optional range and multiple-of constraints. */
  number: (options: NumberOptions = {}) => numeric("number", options),
  /** Creates a schema for finite integers, with optional range and multiple-of constraints. */
  integer: (options: NumberOptions = {}) => numeric("integer", options),
  /** Creates a schema for boolean values. */
  boolean: (options: CommonOptions = {}) =>
    make<boolean>({ type: "boolean", ...options }, (value, path) =>
      typeof value === "boolean"
        ? ok(value)
        : bad([issue(path, "invalid_type", "Expected boolean.")]),
    ),
  /** Creates a schema that only accepts `null`. */
  null: (options: CommonOptions = {}) =>
    make<null>({ type: "null", ...options }, (value, path) =>
      value === null ? ok(null) : bad([issue(path, "invalid_type", "Expected null.")]),
    ),
  /** Creates a schema for plain objects with a fixed set of properties. */
  object,
  /** Creates a schema for arrays, with optional length and uniqueness constraints. */
  array,
  /** Creates a schema for objects whose values all conform to `values`, keyed by arbitrary strings. */
  record: <T>(values: Schema<T>, options: CommonOptions = {}) => {
    const valueSchema = childSchema(values, "schema.record(values)") as Schema<T>;
    return makeObject<Record<string, T>>(
      { type: "object", ...options, additionalProperties: valueSchema.jsonSchema },
      (value, path, parseOptions) => {
        if (!value || typeof value !== "object" || Array.isArray(value)) {
          return bad([issue(path, "invalid_type", "Expected object.")]);
        }
        const limit = issueLimit(parseOptions);
        const output: Record<string, T> = {};
        const issues: Issue[] = [];
        for (const [key, entry] of Object.entries(value)) {
          if (issues.length >= limit) break;
          const result = valueSchema.safeParse(entry, within(limit - issues.length));
          if (result.success) {
            Object.defineProperty(output, key, {
              configurable: true,
              enumerable: true,
              value: result.data,
              writable: true,
            });
          } else appendIssues(issues, result.issues, [...path, key], limit);
        }
        return issues.length ? failed(issues, limit) : ok(output);
      },
    );
  },
  /** Creates a schema that accepts only one of the given literal `values`. */
  enum: <const T extends readonly (string | number | boolean)[]>(
    values: T,
    options: CommonOptions = {},
  ) => {
    if (values.length === 0) throw new TypeError("schema.enum requires at least one value.");
    values = [...values] as unknown as T;
    for (const value of values) finiteLiteral(value, "schema.enum");
    if (new Set(values).size !== values.length)
      throw new TypeError("schema.enum values must be unique.");
    return make<T[number]>({ ...options, enum: canonicalProjectionArray(values) }, (value, path) =>
      values.includes(value as T[number])
        ? ok(value as T[number])
        : bad([issue(path, "invalid_enum", "Invalid enum value.")]),
    );
  },
  /** Creates a schema that accepts only the exact `value`. */
  literal: <const T extends string | number | boolean | null>(
    value: T,
    options: CommonOptions = {},
  ) => {
    finiteLiteral(value, "schema.literal", true);
    return make<T>({ ...options, const: value }, (input, path) =>
      input === value ? ok(value) : bad([issue(path, "invalid_literal", "Invalid literal value.")]),
    );
  },
  /** Wraps `value` so it also accepts `undefined`; used to mark object properties as optional. */
  optional: <T>(value: Schema<T>): OptionalSchema<T> => {
    const child = childSchema(value, "schema.optional(value)") as Schema<T>;
    const result = Object.freeze({
      jsonSchema: child.jsonSchema,
      __optional: true as const,
      safeParse: (input: unknown, options?: ParseOptions) =>
        input === undefined ? ok(undefined) : child.safeParse(input, options),
      // Its JSON Schema is the child's, so a reference stays one.
      ...(child.target ? { target: child.target } : {}),
    });
    optionalSchemas.add(result);
    return result;
  },
  /** Wraps `value` so it also accepts `null`, preserving nested optionality. */
  nullable: <T extends Schema>(value: T): NullableSchema<T> => {
    const child = childSchema(value, "schema.nullable(value)") as T;
    const result = make<InferSchema<T> | null>(
      { anyOf: [child.jsonSchema, { type: "null" }] },
      (input, _path, options) =>
        input === null
          ? ok(null)
          : (child.safeParse(input, options) as SafeParseResult<InferSchema<T>>),
    );
    if (!optionalSchemas.has(child)) return result as NullableSchema<T>;
    const optionalResult = Object.freeze({ ...result, __optional: true as const });
    optionalSchemas.add(optionalResult);
    return optionalResult as NullableSchema<T>;
  },
  /** Creates a schema that requires exactly one of `values` to match (JSON Schema `oneOf`). */
  oneOf: <const T extends readonly Schema[]>(...values: T) => {
    const children = childSchemas(values, "oneOf");
    return make<InferSchema<T[number]>>(
      { oneOf: canonicalProjectionArray(children.map((value) => value.jsonSchema)) },
      (input, path) => {
        const matches = unreported(() =>
          children.map((value) => value.safeParse(input, firstIssueOnly)),
        ).filter((result) => result.success);
        return matches.length === 1
          ? ok(matches[0]!.data as InferSchema<T[number]>)
          : bad([
              issue(
                path,
                "invalid_union",
                matches.length === 0
                  ? "No union member matched."
                  : "Expected exactly one union member to match.",
              ),
            ]);
      },
    );
  },
  /** Creates a schema that accepts a value matched by any of `values` (JSON Schema `anyOf`). */
  anyOf: <const T extends readonly Schema[]>(...values: T) => {
    const children = childSchemas(values, "anyOf");
    return make<InferSchema<T[number]>>(
      { anyOf: canonicalProjectionArray(children.map((value) => value.jsonSchema)) },
      (input, path) => {
        for (const value of children) {
          const result = unreported(() => value.safeParse(input, firstIssueOnly));
          if (result.success) return ok(result.data as InferSchema<T[number]>);
        }
        return bad([issue(path, "invalid_union", "No union member matched.")]);
      },
    );
  },
  /**
   * Creates a schema requiring a value to satisfy every schema in `values` (JSON Schema `allOf`),
   * merging their parsed object results. Strict object members compose their recognized keys;
   * the projection uses `unevaluatedProperties: false` so external validators enforce the same
   * union of recognized keys. An `unrecognized_key` issue is only reported if every member schema
   * rejects that key. Members may produce deeply equal values for the same parsed key; differing
   * values produce a `conflicting_value` issue instead of using member order to choose a value.
   */
  allOf: <const T extends readonly Schema[]>(...values: T) => {
    const children = childSchemas(values, "allOf");
    const parse: Parser<UnionToIntersection<InferSchema<T[number]>>> = (
      input,
      path,
      parseOptions,
    ) => {
      const limit = issueLimit(parseOptions);
      // Members list keys that other members recognize, so they get some slack.
      const memberLimit = limit + 100;
      // A parsed member that stopped early may not have listed every such key.
      let truncated = false;
      const strict: StrictObject[] = [];
      let output: unknown = input;
      const issues: Issue[] = [];
      // Members list keys that another member may know, which are not reported.
      const suggestionsBefore = suggestionsLeft!;
      const unknownCounts = new Map<string | number, { issue: Issue; count: number }>();
      const parsedValues = new Map<string, unknown>();
      const conflictingKeys = new Set<string>();
      let listedFirst: readonly (string | number)[] = [];
      for (const [index, value] of children.entries()) {
        if (index === 1) listedFirst = [...unknownCounts.keys()];
        const shape = strictObjectOf(value);
        if (shape?.checksKeys(input)) strict.push(shape);
        suggestionsLeft = suggestionsBefore;
        const result = shape
          ? shape.parse(input, memberLimit)
          : value.safeParse(input, within(memberLimit));
        if (!result.success) {
          truncated ||= !shape && result.issues.length >= memberLimit;
          // A strict object lists no unknown keys here, so it may fail with no issues.
          for (const entry of shape ? result.issues : childIssues(result.issues)) {
            if (entry.code !== "unrecognized_key" || entry.path.length !== 1) {
              issues.push(entry);
              continue;
            }
            const key = entry.path[0]!;
            const previous = unknownCounts.get(key);
            unknownCounts.set(key, { issue: entry, count: (previous?.count ?? 0) + 1 });
          }
          continue;
        }
        if (typeof result.data === "object" && result.data) {
          for (const [key, parsedValue] of Object.entries(result.data)) {
            if (
              parsedValues.has(key) &&
              !parsedValuesEqual(parsedValues.get(key), parsedValue) &&
              !conflictingKeys.has(key)
            ) {
              conflictingKeys.add(key);
              issues.push(
                issue(
                  [key],
                  "conflicting_value",
                  `allOf members produced conflicting values for key ${JSON.stringify(key)}.`,
                ),
              );
            } else if (!parsedValues.has(key)) {
              parsedValues.set(key, parsedValue);
            }
          }
        }
        output =
          isPlainRecord(output) && isPlainRecord(result.data)
            ? { ...output, ...result.data }
            : result.data;
      }
      // Only the unknown keys that are reported count.
      suggestionsLeft =
        suggestionsBefore - issues.filter((entry) => entry.code === "unrecognized_key").length;
      if (children.length === 1) listedFirst = [...unknownCounts.keys()];
      // A key is unknown only if every member rejects it. Strict objects did not
      // list theirs, so count them here, building no more issues than are wanted.
      const keys = strict.length ? Object.keys(input as object) : [];
      const present = new Set<string | number>(keys);
      const last = strictObjectOf(children[children.length - 1]!);
      // Keys are reported in the order the first member meets them: those it
      // listed, then, for a strict object, the rest of the input.
      const inOrder = strictObjectOf(children[0]!)
        ? new Set([...listedFirst, ...keys, ...unknownCounts.keys()])
        : unknownCounts.keys();
      for (const key of inOrder) {
        if (issues.length >= limit) break;
        const listed = unknownCounts.get(key);
        let count = listed?.count ?? 0;
        if (present.has(key)) for (const shape of strict) if (!shape.knows(key as string)) count++;
        if (count !== children.length) continue;
        const suggest = takeSuggestion();
        issues.push(
          last && typeof key === "string" && !last.knows(key)
            ? last.unknownKey(key, suggest)
            : listed!.issue,
        );
      }
      if (issues.length) return failed(issues, limit);
      // A member that stopped early may not have reached a key every member
      // rejects, so only a complete parse can succeed.
      if (truncated) {
        suggestionsLeft = suggestionsBefore;
        return parse(input, path);
      }
      return ok(output as UnionToIntersection<InferSchema<T[number]>>);
    };
    return allOfSchema(children, parse);
  },
  /**
   * Creates a schema from a hand-written JSON Schema and parser, for cases the built-in
   * builders don't cover, including manually implemented recursion. This does not discover
   * recursion or synthesize `$ref`; the caller owns the complete projection. Only the draft
   * 2020-12 dialect (or no `$schema`) is accepted.
   */
  raw: <T>(
    jsonSchema: JsonSchema,
    safeParse: (value: unknown, options?: ParseOptions) => SafeParseResult<T>,
  ): Schema<T> => {
    const dialect = jsonSchema.$schema;
    if (dialect !== undefined && dialect !== "https://json-schema.org/draft/2020-12/schema") {
      throw new Error(`Unsupported JSON Schema dialect: ${String(dialect)}.`);
    }
    return make<T>(jsonSchema as Record<string, unknown>, (value, _path, options) => {
      if (!options) return safeParse(value);
      const result = safeParse(value, options);
      const limit = issueLimit(options);
      return result.success || result.issues.length <= limit
        ? result
        : failed(result.issues, limit);
    });
  },
});
