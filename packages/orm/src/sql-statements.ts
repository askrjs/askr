/** One token of a PostgreSQL script; a `;` or parenthesis inside a longer one ends nothing. */
const TOKEN = new RegExp(
  [
    /(?<space>\s+|--[^\n\r]*)/,
    /(?<comment>\/\*)/,
    /[eE]'(?:[^'\\]|\\[\s\S]|'')*'/,
    /'(?:[^']|'')*'/,
    /"(?:[^"]|"")*"/,
    /(?<tag>\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$)[\s\S]*?\k<tag>/,
    /(?<word>[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*)/,
    /[\s\S]/,
  ]
    .map((part) => part.source)
    .join("|"),
  "y",
);

/** The end of the block comment that opens at `start`. PostgreSQL comments nest. */
function commentEnd(sql: string, start: number): number {
  const marks = /\/\*|\*\//g;
  marks.lastIndex = start;
  let depth = 0;
  for (let mark = marks.exec(sql); mark; mark = marks.exec(sql)) {
    depth += mark[0] === "/*" ? 1 : -1;
    if (depth === 0) return marks.lastIndex;
  }
  return sql.length;
}

export interface Statement {
  readonly sql: string;
  /** The first word, in lower case. */
  readonly keyword: string;
}

/** Splits a PostgreSQL script into its statements. */
export function splitStatements(sql: string): Statement[] {
  const statements: Statement[] = [];
  let start = 0;
  let keyword: string | undefined;
  let parentheses = 0;
  // Open `BEGIN ATOMIC` function bodies and the `CASE`s in them, which hold their own `;`.
  let blocks = 0;
  let previous = "";
  let index = 0;
  const end = () => {
    if (keyword !== undefined) statements.push({ sql: sql.slice(start, index), keyword });
    start = index;
    keyword = undefined;
  };
  while (index < sql.length) {
    TOKEN.lastIndex = index;
    const match = TOKEN.exec(sql)!;
    const [token] = match;
    if (match.groups!["comment"]) {
      index = commentEnd(sql, index);
      continue;
    }
    index += token.length;
    if (match.groups!["space"]) continue;
    const word = match.groups!["word"]?.toLowerCase() ?? "";
    if (token === ";" && parentheses === 0 && blocks === 0) {
      end();
      continue;
    }
    keyword ??= word;
    if (token === "(") parentheses += 1;
    else if (token === ")") parentheses -= 1;
    else if (word === "atomic" && previous === "begin") blocks += 1;
    else if (blocks > 0 && word === "case") blocks += 1;
    else if (blocks > 0 && word === "end") blocks -= 1;
    previous = word;
  }
  end();
  return statements;
}
