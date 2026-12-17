import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { parseInserts, SqlParseError } from "../src/sql.ts";

test("reads strings, escapes, numbers, booleans and null", () => {
  const [ins] = parseInserts(
    "insert into public.t (a, b, c, d, e, f) values ('it''s', E'x\\ny\\\\z', 12, -3.5, true, null), ('', E'', 0, 0, false, null) on conflict (a) do nothing;",
    "t.sql",
  );
  assert.equal(ins!.table, "t");
  assert.deepEqual(ins!.rows[0], {
    a: "it's",
    b: "x\ny\\z",
    c: 12,
    d: -3.5,
    e: true,
    f: null,
  });
  assert.equal(ins!.rows.length, 2);
});

test("comments are skipped, but -- and ; inside a string are text", () => {
  const sql =
    "-- a comment; insert into public.nope (a) values (1);\n/* block */ insert into public.t (a) values ('x -- not a comment; still text'); select 1;";
  const found = parseInserts(sql, "t.sql");
  assert.equal(found.length, 1);
  assert.equal(found[0]!.rows[0]!.a, "x -- not a comment; still text");
});

test("statements other than insert are skipped", () => {
  assert.deepEqual(
    parseInserts("update public.t set a = 1; delete from public.t;", "t.sql"),
    [],
  );
});

test("failure: unterminated string names the file and line", () => {
  assert.throws(
    () =>
      parseInserts("\n\ninsert into public.t (a) values ('oops);", "bad.sql"),
    (e: unknown) =>
      e instanceof SqlParseError &&
      /bad\.sql:3: unterminated string/.test(e.message),
  );
});

test("failure: column and value counts must match", () => {
  assert.throws(
    () => parseInserts("insert into public.t (a, b) values ('x');", "bad.sql"),
    /1 values but 2 columns/,
  );
});

test("failure: unsupported values are rejected, not guessed", () => {
  assert.throws(
    () => parseInserts("insert into public.t (a) values (now());", "bad.sql"),
    /unsupported value/,
  );
});

test("the real lesson files parse to the totals recorded in CLAUDE.md", () => {
  const dir = loadConfig().contentDir;
  const totals: Record<string, number> = {};
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql"))) {
    for (const ins of parseInserts(readFileSync(join(dir, f), "utf8"), f))
      totals[ins.table] = (totals[ins.table] ?? 0) + ins.rows.length;
  }
  assert.deepEqual(totals, {
    lessons: 13,
    sections: 63,
    questions: 176,
    choices: 651,
  });
});
