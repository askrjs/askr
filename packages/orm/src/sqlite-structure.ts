/**
 * Reads the structure of a SQLite schema for tooling. The declaration is compared with the
 * migration history by reading both through here, so what SQLite reports counts and nothing
 * else does. What a definition has no way to declare is returned as `notes`, which are warned
 * about and not compared. What the pragmas leave out is read from the stored `CREATE` statements.
 */
import type { DatabaseSync } from "node:sqlite";
import type { TableConstraint } from "./schema";
import type { SchemaSnapshot, SnapshotColumn, SnapshotTable, TableNote } from "./tooling-impl";

interface Token {
  readonly kind: "word" | "quoted" | "string" | "number" | "punct";
  readonly text: string;
}

const TOKEN =
  /\s+|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|([xX]?'(?:[^']|'')*')|("(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\])|((?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?[\w]*)|([\p{L}_][\p{L}\p{N}_$]*)|(<>|!=|==|<=|>=|\|\||<<|>>|->>|->|[\s\S])/gu;

function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  for (const [, string, quoted, number, word, punct] of sql.matchAll(TOKEN)) {
    if (string !== undefined) tokens.push({ kind: "string", text: string });
    else if (quoted !== undefined) tokens.push({ kind: "quoted", text: quoted });
    else if (number !== undefined) tokens.push({ kind: "number", text: number });
    else if (word !== undefined) tokens.push({ kind: "word", text: word });
    else if (punct !== undefined) tokens.push({ kind: "punct", text: punct });
  }
  return tokens;
}

const KEYWORDS = new Set(
  (
    "all and as asc between by case cast check collate cross current_date current_time " +
    "current_timestamp default desc distinct else end escape except exists false from full glob " +
    "group having in inner intersect is isnull join key left like limit natural not notnull " +
    "null offset on or order outer primary references right select table then to true union " +
    "unique using values when where window with"
  ).split(" "),
);

function unquote(token: Token): string {
  if (token.kind !== "quoted" && token.kind !== "string") return token.text;
  const inner = token.text.slice(1, -1);
  const quote = token.text[0]!;
  return quote === "[" ? inner : inner.replaceAll(quote + quote, quote);
}

function isWord(token: Token | undefined, word: string): boolean {
  return token?.kind === "word" && token.text.toLowerCase() === word;
}

/** The index of the parenthesis that closes the one at `open`. */
function closing(tokens: readonly Token[], open: number): number {
  let depth = 0;
  for (let index = open; index < tokens.length; index += 1) {
    if (tokens[index]!.text === "(") depth += 1;
    else if (tokens[index]!.text === ")" && --depth === 0) return index;
  }
  return tokens.length;
}

function splitList(tokens: readonly Token[]): Token[][] {
  const items: Token[][] = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (token.text === "(") depth += 1;
    else if (token.text === ")") depth -= 1;
    if (token.text === "," && depth === 0) items.push([]);
    else items.at(-1)!.push(token);
  }
  return items.filter((item) => item.length > 0);
}

/**
 * One spelling for SQL that means the same: without spacing, comments, redundant outer
 * parentheses or unneeded identifier quotes. Strings stay as written.
 *
 * - `expression`: identifiers are case-insensitive. A double-quoted word that names no column is
 *   kept, because SQLite then reads it as a string.
 * - `view`: identifiers keep their case, which names the result columns.
 * - `default`: a double-quoted word is a string.
 */
function canonical(
  input: readonly Token[],
  mode: "expression" | "view" | "default",
  columns: ReadonlySet<string> = new Set(),
): string {
  let tokens = input;
  while (tokens[0]?.text === "(" && closing(tokens, 0) === tokens.length - 1)
    tokens = tokens.slice(1, -1);
  return tokens
    .map((token) => {
      if (token.kind === "punct") {
        return token.text === "==" ? "=" : token.text === "!=" ? "<>" : token.text;
      }
      if (token.kind === "string")
        return token.text[0] === "'" ? token.text : `x${token.text.slice(1)}`;
      if (token.kind === "number") return token.text.toLowerCase();
      if (token.kind === "word") {
        const lower = token.text.toLowerCase();
        return mode === "view" && !KEYWORDS.has(lower) ? token.text : lower;
      }
      const name = unquote(token);
      const string =
        token.text[0] === '"' &&
        (mode === "default" || (mode === "expression" && !columns.has(name.toLowerCase())));
      const bare = /^[a-z_][a-z0-9_]*$/i.test(name) && !KEYWORDS.has(name.toLowerCase());
      if (string) return token.text;
      const spelled = mode === "view" ? name : name.toLowerCase();
      return bare ? spelled : `"${spelled.replaceAll('"', '""')}"`;
    })
    .join(" ");
}

/** A declared type as SQLite stores it for the ORM's column types; other names stay. */
export function sqliteType(dataType: string): string {
  const type = dataType
    .toLowerCase()
    .replace(/\s*([(),])\s*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (type === "uuid" || type === "json" || type === "date" || type.startsWith("timestamp"))
    return "text";
  if (type === "boolean" || type === "bigint") return "integer";
  if (type === "bytes" || type === "bytea") return "blob";
  return type === "double precision" ? "real" : type;
}

/** The type names some column builder writes to SQLite. */
const DECLARABLE_TYPE = /^(?:text|integer|real|blob|numeric(?:\(\d+(?:,\d+)?\))?)$/;

/** A type no definition can name compares as what SQLite makes of it, its affinity. */
function columnType(row: ColumnRow, notes: TableNote[]): string {
  const type = sqliteType(row.type);
  if (DECLARABLE_TYPE.test(type)) return type;
  const affinity = type.includes("int")
    ? "integer"
    : /char|clob|text/.test(type)
      ? "text"
      : type === "" || type.includes("blob")
        ? "blob"
        : /real|floa|doub/.test(type)
          ? "real"
          : "numeric";
  notes.push(
    note(
      row.type === "" ? "NO TYPE" : `TYPE ${row.type}`,
      `SQLite gives the column ${affinity.toUpperCase()} affinity`,
      row.name,
    ),
  );
  return affinity;
}

interface TableClauses {
  readonly checks: { readonly name?: string; readonly expression: string }[];
  /** Constraint names of `UNIQUE` clauses, by their lower-cased column names. */
  readonly uniqueNames: Map<string, string>;
  readonly generated: Map<string, string>;
  readonly collations: Map<string, string>;
  readonly notes: TableNote[];
}

/** A clause of the history that a definition has no way to declare, and what it does. */
function note(feature: string, meaning: string, column?: string): TableNote {
  return { ...(column === undefined ? {} : { column }), feature, meaning };
}

/** Reads what no pragma reports from a table's stored `CREATE TABLE` statement. */
function tableClauses(sql: string, columns: ReadonlySet<string>): TableClauses {
  const clauses: TableClauses = {
    checks: [],
    uniqueNames: new Map(),
    generated: new Map(),
    collations: new Map(),
    notes: [],
  };
  const tokens = tokenize(sql);
  const open = tokens.findIndex((token) => token.text === "(");
  // A virtual table need not list anything.
  if (open < 0) return clauses;
  for (const item of splitList(tokens.slice(open + 1, closing(tokens, open)))) {
    const constraint = ["constraint", "primary", "unique", "check", "foreign"].some((word) =>
      isWord(item[0], word),
    );
    const column = constraint ? undefined : unquote(item[0]!);
    let name: string | undefined;
    for (let index = constraint ? 0 : 1; index < item.length; index += 1) {
      const token = item[index]!;
      const next = item[index + 1];
      if (isWord(token, "constraint") && next) {
        name = unquote(next);
        index += 1;
      } else if (isWord(token, "check") && next?.text === "(") {
        const end = closing(item, index + 1);
        clauses.checks.push({
          ...(name === undefined ? {} : { name }),
          expression: canonical(item.slice(index + 1, end + 1), "expression", columns),
        });
        name = undefined;
        index = end;
      } else if (isWord(token, "unique")) {
        let names = column ?? "";
        if (next?.text === "(") {
          const end = closing(item, index + 1);
          names = splitList(item.slice(index + 2, end))
            .map((part) => unquote(part[0]!))
            .join(",");
          index = end;
        }
        if (name !== undefined) clauses.uniqueNames.set(names.toLowerCase(), name);
        name = undefined;
      } else if (column !== undefined && isWord(token, "as") && next?.text === "(") {
        const end = closing(item, index + 1);
        clauses.generated.set(
          column,
          canonical(item.slice(index + 1, end + 1), "expression", columns),
        );
        index = end;
      } else if (column !== undefined && isWord(token, "collate") && next) {
        const collation = unquote(next).toLowerCase();
        if (collation !== "binary") clauses.collations.set(column, collation);
        index += 1;
      } else if (isWord(token, "conflict") && next && !isWord(next, "abort")) {
        const resolution = next.text.toUpperCase();
        clauses.notes.push(
          note(
            `ON CONFLICT ${resolution}`,
            `a write that breaks this constraint applies ${resolution} instead of failing`,
            column,
          ),
        );
      } else if (isWord(token, "autoincrement")) {
        clauses.notes.push(note("AUTOINCREMENT", "the ids of deleted rows are not reused", column));
      } else if (isWord(token, "deferred") && isWord(item[index - 1], "initially")) {
        clauses.notes.push(
          note(
            "DEFERRABLE INITIALLY DEFERRED",
            "the foreign key is checked at commit, not at each statement",
            column ?? foreignKeyColumns(item),
          ),
        );
      } else if (isWord(token, "default") && !isWord(item[index - 1], "set")) {
        // The value is read from the pragma; skip it so it cannot look like a clause.
        index = next?.text === "(" ? closing(item, index + 1) : index + 1;
      } else if (token.text === "(") {
        index = closing(item, index);
      }
    }
  }
  return clauses;
}

function foreignKeyColumns(item: readonly Token[]): string {
  const open = item.findIndex((token) => token.text === "(");
  return splitList(item.slice(open + 1, closing(item, open)))
    .map((part) => unquote(part[0]!))
    .join(", ");
}

interface ColumnRow {
  readonly name: string;
  readonly type: string;
  readonly notnull: number;
  readonly dflt_value: string | null;
  readonly pk: number;
  readonly hidden: number;
}

interface IndexRow {
  readonly name: string;
  readonly unique: number;
  readonly origin: string;
  readonly partial: number;
}

interface ForeignKeyRow {
  readonly id: number;
  readonly table: string;
  readonly from: string;
  readonly to: string | null;
  readonly on_update: string;
  readonly on_delete: string;
}

interface SchemaObject {
  readonly type: string;
  readonly name: string;
  readonly sql: string | null;
}

function quote(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function pragma<Row>(database: DatabaseSync, name: string, argument: string): Row[] {
  return database.prepare(`PRAGMA ${name}(${quote(argument)})`).all() as unknown as Row[];
}

/** An index's expressions and predicate, from its `CREATE INDEX` statement. */
function indexDefinition(sql: string, columns: ReadonlySet<string>) {
  const tokens = tokenize(sql);
  const open = tokens.findIndex((token) => token.text === "(");
  const end = closing(tokens, open);
  const expressions = splitList(tokens.slice(open + 1, end)).map((part) =>
    canonical(isWord(part.at(-1), "asc") ? part.slice(0, -1) : part, "expression", columns),
  );
  const where = tokens.slice(end + 1);
  return {
    expressions,
    ...(isWord(where[0], "where")
      ? { where: canonical(where.slice(1), "expression", columns) }
      : {}),
  };
}

function readTable(
  database: DatabaseSync,
  entry: SchemaObject,
  objects: readonly SchemaObject[],
  tableNames: ReadonlyMap<string, string>,
): SnapshotTable {
  const rows = pragma<ColumnRow>(database, "table_xinfo", entry.name);
  const columnNames = new Set(rows.map((row) => row.name.toLowerCase()));
  const clauses = tableClauses(entry.sql!, columnNames);
  const notes = [...clauses.notes];
  const [list] = pragma<{ wr: number; strict: number }>(database, "table_list", entry.name);
  if (list?.wr)
    notes.push(note("WITHOUT ROWID", "rows are stored by primary key and have no rowid"));
  if (list?.strict) notes.push(note("STRICT", "SQLite rejects a value of the wrong type"));
  for (const [column, collation] of clauses.collations) {
    const name = collation.toUpperCase();
    notes.push(
      note(`COLLATE ${name}`, `text is compared, sorted and kept unique by ${name}`, column),
    );
  }

  const constraints: TableConstraint[] = clauses.checks.map((check) => ({
    kind: "check",
    ...check,
  }));
  for (const index of pragma<IndexRow>(database, "index_list", entry.name)) {
    const parts = pragma<{ name: string | null; desc: number; coll: string; key: number }>(
      database,
      "index_xinfo",
      index.name,
    ).filter((part) => part.key);
    if (index.origin === "u") {
      const columns = parts.map((part) => part.name!);
      const name = clauses.uniqueNames.get(columns.join(",").toLowerCase());
      constraints.push({ kind: "unique", ...(name === undefined ? {} : { name }), columns });
      for (const part of parts) {
        const collation = part.coll.toLowerCase();
        if (collation !== (clauses.collations.get(part.name!) ?? "binary"))
          notes.push(
            note(
              `COLLATE ${part.coll.toUpperCase()} IN UNIQUE`,
              `uniqueness is decided by ${part.coll.toUpperCase()}`,
              part.name!,
            ),
          );
        if (part.desc)
          notes.push(
            note("DESC IN UNIQUE", "the unique index is kept in descending order", part.name!),
          );
      }
    } else if (index.origin === "c") {
      constraints.push({
        kind: "index",
        name: index.name,
        unique: Boolean(index.unique),
        ...indexDefinition(
          objects.find((object) => object.type === "index" && object.name === index.name)!.sql!,
          columnNames,
        ),
      });
    } else if (parts.some((part) => part.desc)) {
      notes.push(
        note(
          "DESC PRIMARY KEY",
          "the key is kept in descending order, and an integer key is not the rowid",
        ),
      );
    }
  }

  const grouped = new Map<number, ForeignKeyRow[]>();
  for (const row of pragma<ForeignKeyRow>(database, "foreign_key_list", entry.name)) {
    grouped.set(row.id, [...(grouped.get(row.id) ?? []), row]);
  }
  const references = new Map<string, NonNullable<SnapshotColumn["reference"]>>();
  /** Further keys on a column that has one. A definition can declare any one of them. */
  const otherReferences: NonNullable<SnapshotTable["otherReferences"]>[number][] = [];
  for (const parts of grouped.values()) {
    const [first] = parts as [ForeignKeyRow];
    const target = tableNames.get(first.table.toLowerCase()) ?? first.table;
    const targetColumns = pragma<ColumnRow>(database, "table_xinfo", target);
    const primary = targetColumns.filter((row) => row.pk).sort((a, b) => a.pk - b.pk);
    const referenced = parts.map((part, position) => {
      const name = part.to ?? primary[position]?.name ?? "";
      return (
        targetColumns.find((row) => row.name.toLowerCase() === name.toLowerCase())?.name ?? name
      );
    });
    const source = parts.map((part) => part.from).join(", ");
    for (const [event, action, effect] of [
      ["DELETE", first.on_delete, "deleting the referenced row"],
      ["UPDATE", first.on_update, "changing the referenced key"],
    ] as const) {
      if (action !== "NO ACTION")
        notes.push(note(`ON ${event} ${action}`, `${effect} applies ${action} here`, source));
    }
    const reference = { schema: "public", table: target, column: referenced[0]! };
    if (parts.length > 1) {
      notes.push(
        note(
          "COMPOSITE FOREIGN KEY",
          `the columns together reference ${target} (${referenced.join(", ")})`,
          source,
        ),
      );
    } else if (references.has(first.from)) {
      otherReferences.push({ column: first.from, reference });
    } else {
      references.set(first.from, reference);
    }
  }

  const primary = rows.filter((row) => row.pk).sort((a, b) => a.pk - b.pk);
  const columns = rows.map((row): SnapshotColumn => {
    const fallback =
      row.dflt_value === null ? "null" : canonical(tokenize(row.dflt_value), "default");
    const reference = references.get(row.name);
    if (row.hidden === 2)
      notes.push(
        note("VIRTUAL GENERATED", "the value is computed when read and not stored", row.name),
      );
    return {
      property: row.name,
      name: row.name,
      dataType: columnType(row, notes),
      // SQLite lets a primary key hold NULL unless told otherwise; the ORM never writes one.
      nullable: !row.notnull && !row.pk,
      primaryKey: Boolean(row.pk),
      unique: false,
      ...(fallback === "null" ? {} : { default: fallback }),
      ...(row.hidden === 2 || row.hidden === 3
        ? { generated: clauses.generated.get(row.name)! }
        : {}),
      ...(reference === undefined ? {} : { reference }),
    };
  });

  return {
    schema: "public",
    name: entry.name,
    columns: columns.sort((left, right) => left.name.localeCompare(right.name)),
    constraints: constraints.sort((left, right) =>
      JSON.stringify(left).localeCompare(JSON.stringify(right)),
    ),
    ...(primary.length > 1 ? { primaryKeyColumns: primary.map((row) => row.name) } : {}),
    ...(otherReferences.length === 0 ? {} : { otherReferences }),
    ...(notes.length === 0 ? {} : { notes }),
  };
}

function queryText(tokens: Token[]): string {
  while (tokens.at(-1)?.text === ";") tokens.pop();
  return canonical(tokens, "view");
}

/** A view's query as {@link readSqliteSchema} writes it. */
export function canonicalQuery(sql: string): string {
  return queryText(tokenize(sql));
}

/** The query of a `CREATE VIEW` statement, and the column list before it if it has one. */
function viewQuery(
  database: DatabaseSync,
  name: string,
  sql: string,
): { readonly query: string; readonly columnList?: string } {
  const tokens = tokenize(sql);
  let index = tokens.findIndex((token) => isWord(token, "view")) + 2;
  let columns: Token[] = [];
  for (; index < tokens.length && !isWord(tokens[index], "as"); index += 1) {
    if (tokens[index]!.text !== "(") continue;
    const end = closing(tokens, index);
    columns = tokens.slice(index, end + 1);
    index = end;
  }
  const query = queryText(tokens.slice(index + 1));
  if (columns.length === 0) return { query };
  const columnList = canonical(columns, "view");
  // A list that only repeats the query's own names changes nothing. Any other is part of it.
  const names = (rows: readonly { readonly name: string }[]) =>
    JSON.stringify(rows.map((row) => row.name));
  const own = database.prepare(
    tokens
      .slice(index + 1)
      .map((token) => token.text)
      .join(" "),
  );
  return names(pragma<ColumnRow>(database, "table_xinfo", name)) === names(own.columns())
    ? { query, columnList }
    : { query: `${columnList} as ${query}` };
}

function virtualTable(name: string): SnapshotTable {
  return {
    schema: "public",
    name,
    columns: [],
    constraints: [],
    virtual: true,
    notes: [note("VIRTUAL TABLE", "it and its shadow tables are not compared")],
  };
}

export function readSqliteSchema(database: DatabaseSync): SchemaSnapshot {
  const objects = database
    .prepare(
      "SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name",
    )
    .all() as unknown as SchemaObject[];
  // A virtual table keeps its data in shadow tables, which are its own business.
  const kinds = new Map(
    (database.prepare("PRAGMA main.table_list").all() as { name: string; type: string }[]).map(
      (entry) => [entry.name, entry.type],
    ),
  );
  const tables = objects.filter(
    (entry) => entry.type === "table" && kinds.get(entry.name) !== "shadow",
  );
  const tableNames = new Map(tables.map((entry) => [entry.name.toLowerCase(), entry.name]));
  const order = (left: { name: string }, right: { name: string }) =>
    left.name.localeCompare(right.name);
  return {
    version: 1,
    enums: [],
    tables: tables
      .map((entry) =>
        kinds.get(entry.name) === "virtual"
          ? virtualTable(entry.name)
          : readTable(database, entry, objects, tableNames),
      )
      .sort(order),
    views: objects
      .filter((entry) => entry.type === "view")
      .map((entry) => ({
        kind: "view" as const,
        schema: "public",
        name: entry.name,
        ...viewQuery(database, entry.name, entry.sql!),
      }))
      .sort(order),
  };
}
