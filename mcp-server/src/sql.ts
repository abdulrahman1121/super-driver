// A small parser for the one SQL shape our lesson files use:
//   insert into public.<table> (<columns>) values (<literals>), (<literals>) ... on conflict ...;
// It reads string, number, boolean and null literals only. Anything else is a
// SqlParseError that names the file and line, so a bad edit fails loudly instead of
// being skipped silently.

export type Literal = string | number | boolean | null;
export type Row = Record<string, Literal>;
export type SqlInsert = { table: string; line: number; rows: Row[] };

export class SqlParseError extends Error {
  constructor(file: string, line: number, message: string) {
    super(`${file}:${line}: ${message}`);
    this.name = "SqlParseError";
  }
}

const ESCAPES: Record<string, string> = {
  n: "\n",
  t: "\t",
  r: "\r",
  b: "\b",
  f: "\f",
};

class Scanner {
  pos = 0;
  readonly src: string;
  readonly file: string;

  constructor(src: string, file: string) {
    this.src = src;
    this.file = file;
  }

  get eof(): boolean {
    return this.pos >= this.src.length;
  }

  line(at = this.pos): number {
    let n = 1;
    for (let i = 0; i < at && i < this.src.length; i++)
      if (this.src[i] === "\n") n++;
    return n;
  }

  fail(message: string, at = this.pos): never {
    throw new SqlParseError(this.file, this.line(at), message);
  }

  // Skips whitespace and comments (-- line comments and /* block comments */).
  skipTrivia(): void {
    for (;;) {
      const c = this.src[this.pos];
      if (c !== undefined && /\s/.test(c)) this.pos++;
      else if (this.src.startsWith("--", this.pos)) {
        const nl = this.src.indexOf("\n", this.pos);
        this.pos = nl === -1 ? this.src.length : nl + 1;
      } else if (this.src.startsWith("/*", this.pos)) {
        const end = this.src.indexOf("*/", this.pos + 2);
        if (end === -1) this.fail("unterminated /* comment");
        this.pos = end + 2;
      } else return;
    }
  }

  peekWord(): string {
    this.skipTrivia();
    return (
      /^[A-Za-z_][A-Za-z0-9_]*/.exec(
        this.src.slice(this.pos, this.pos + 64),
      )?.[0] ?? ""
    );
  }

  expectWord(word: string): void {
    if (this.peekWord().toLowerCase() !== word) this.fail(`expected "${word}"`);
    this.pos += word.length;
  }

  expectChar(ch: string): void {
    this.skipTrivia();
    if (this.src[this.pos] !== ch) this.fail(`expected "${ch}"`);
    this.pos++;
  }

  tryChar(ch: string): boolean {
    this.skipTrivia();
    if (this.src[this.pos] === ch) {
      this.pos++;
      return true;
    }
    return false;
  }

  identifier(): string {
    this.skipTrivia();
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(
      this.src.slice(this.pos, this.pos + 128),
    );
    if (!m) this.fail("expected an identifier");
    this.pos += m[0].length;
    return m[0];
  }

  // 'plain' strings only know '' as an escape. E'...' strings also know backslashes.
  string(): string {
    this.skipTrivia();
    const start = this.pos;
    let escapes = false;
    if (
      (this.src[this.pos] === "E" || this.src[this.pos] === "e") &&
      this.src[this.pos + 1] === "'"
    ) {
      escapes = true;
      this.pos++;
    }
    if (this.src[this.pos] !== "'") this.fail("expected a string", start);
    this.pos++;
    let out = "";
    for (;;) {
      if (this.eof) this.fail("unterminated string", start);
      const c = this.src[this.pos++];
      if (c === "'") {
        if (this.src[this.pos] === "'") {
          out += "'";
          this.pos++;
        } else return out;
      } else if (escapes && c === "\\") {
        if (this.eof) this.fail("unterminated string", start);
        const next = this.src[this.pos++]!;
        out += ESCAPES[next] ?? next;
      } else out += c;
    }
  }

  literal(): Literal {
    this.skipTrivia();
    const c = this.src[this.pos];
    if (
      c === "'" ||
      ((c === "E" || c === "e") && this.src[this.pos + 1] === "'")
    )
      return this.string();
    const num = /^-?\d+(\.\d+)?/.exec(this.src.slice(this.pos, this.pos + 32));
    if (num) {
      this.pos += num[0].length;
      return Number(num[0]);
    }
    const word = this.peekWord().toLowerCase();
    if (word === "true" || word === "false") {
      this.pos += word.length;
      return word === "true";
    }
    if (word === "null") {
      this.pos += 4;
      return null;
    }
    return this.fail(
      `unsupported value starting "${this.src.slice(this.pos, this.pos + 20)}"`,
    );
  }

  // Skips to just after the next top-level ';' (strings and comments are respected).
  skipStatement(): void {
    for (;;) {
      this.skipTrivia();
      if (this.eof) return;
      const c = this.src[this.pos];
      if (c === "'") this.string();
      else if (c === ";") {
        this.pos++;
        return;
      } else this.pos++;
    }
  }
}

function parseInsert(s: Scanner): SqlInsert {
  const line = s.line();
  s.expectWord("insert");
  s.expectWord("into");
  const schema = s.identifier();
  s.expectChar(".");
  const table = `${schema}.${s.identifier()}`;
  s.expectChar("(");
  const columns: string[] = [s.identifier()];
  while (s.tryChar(",")) columns.push(s.identifier());
  s.expectChar(")");
  s.expectWord("values");

  const rows: Row[] = [];
  do {
    const tupleStart = s.pos;
    s.expectChar("(");
    const values: Literal[] = [s.literal()];
    while (s.tryChar(",")) values.push(s.literal());
    s.expectChar(")");
    if (values.length !== columns.length) {
      s.fail(
        `${values.length} values but ${columns.length} columns in table ${table}`,
        tupleStart,
      );
    }
    rows.push(Object.fromEntries(columns.map((col, i) => [col, values[i]!])));
  } while (s.tryChar(","));

  s.skipStatement(); // "on conflict ... do update set ...;"
  return { table: table.replace(/^public\./, ""), line, rows };
}

export function parseInserts(sql: string, file: string): SqlInsert[] {
  const s = new Scanner(sql, file);
  const inserts: SqlInsert[] = [];
  for (;;) {
    s.skipTrivia();
    if (s.eof) return inserts;
    if (s.peekWord().toLowerCase() === "insert") inserts.push(parseInsert(s));
    else s.skipStatement();
  }
}
