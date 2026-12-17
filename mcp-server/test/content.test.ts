import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadCorpus, questionHash, sectionHash } from "../src/content.ts";
import { Guide } from "../src/guide.ts";
import { GuideFile } from "../src/schemas.ts";
import { validateLesson } from "../src/validate.ts";
import { guideJson, LESSON_SQL, makeWorkspace } from "./helpers.ts";

const guide = new Guide(GuideFile.parse(guideJson()));
const load = (sql: string) =>
  loadCorpus(makeWorkspace({ lessonSql: sql }).config.contentDir);
const rules = (sql: string) =>
  validateLesson(load(sql).lessons[0]!, guide).map((i) => i.rule);

test("a good lesson loads with no problems and validates clean", () => {
  const corpus = load(LESSON_SQL);
  assert.equal(corpus.loadProblems.length, 0);
  assert.equal(corpus.items.size, 3); // 1 section + 2 questions
  assert.deepEqual(validateLesson(corpus.lessons[0]!, guide), []);
});

test("review hash ignores choice positions and order, but not text", () => {
  const q = () => load(LESSON_SQL).items.get("wa-q-test-speed")!;
  const original = q();
  const reordered = load(
    LESSON_SQL.replace(
      "'wa-q-test-speed', 2, 'Slow enough",
      "'wa-q-test-speed', 9, 'Slow enough",
    ),
  ).items.get("wa-q-test-speed")!;
  const edited = load(
    LESSON_SQL.replace("About 400 feet.", "About 500 feet."),
  ).items.get("wa-q-test-speed")!;
  assert.equal(original.hash, reordered.hash);
  assert.notEqual(original.hash, edited.hash);
  assert.equal(
    original.kind === "question" &&
      original.hash === questionHash(original.node),
    true,
  );
  const s = load(LESSON_SQL).items.get("wa-test-night")!;
  assert.equal(s.kind === "section" && s.hash === sectionHash(s.node), true);
});

test("failure: two correct answers, none correct, and one choice", () => {
  const two = LESSON_SQL.replace(
    "'As fast as the limit', false",
    "'As fast as the limit', true",
  );
  assert.ok(rules(two).includes("question.correct-count"));
  const none = LESSON_SQL.replace(
    "'Slow enough to stop within your headlights', true",
    "'Slow enough to stop within your headlights', false",
  );
  assert.ok(rules(none).includes("question.correct-count"));
  const single = LESSON_SQL.replace(
    /  \('wa-q-test-speed-[ac]'.*\n/g,
    "",
  ).replace("false, 'No. Speed is what matters.'),", "false, 'x'),");
  assert.ok(rules(single).includes("question.choice-count"));
});

test("failure: plain-text rule, draft rule, bad citation and missing citation", () => {
  assert.ok(
    rules(
      LESSON_SQL.replace(
        "Night driving',\n   E'At night",
        "Night driving',\n   E'<b>At</b> night",
      ),
    ).includes("text.markup"),
  );
  assert.ok(
    rules(
      LESSON_SQL.replace(
        "'Test lesson', 'A test lesson.', 'WA Driver Guide 5.6', 'draft'",
        "'Test lesson', 'A test lesson.', 'WA Driver Guide 5.6', 'published'",
      ),
    ).includes("status.not-draft"),
  );
  assert.ok(
    rules(
      LESSON_SQL.replace(
        "'WA Driver Guide 5.6, Night driving', 'draft')\non conflict (id) do update set title",
        "'WA Driver Guide 9.9, Nope', 'draft')\non conflict (id) do update set title",
      ),
    ).includes("source.unknown-section"),
  );
  assert.ok(
    rules(
      LESSON_SQL.replace(
        "'How fast should you drive at night?', 'WA Driver Guide 5.6, Night driving'",
        "'How fast should you drive at night?', 'somewhere in the guide'",
      ),
    ).includes("source.no-section"),
  );
});

// Builds a lesson with n questions whose correct answer sits at the given positions.
function lessonWithAnswerPositions(positions: number[]): string {
  const questions = positions
    .map(
      (_, i) =>
        `('wa-q-t${i}', 'wa-test-night', ${i + 1}, 'Question ${i}?', 'WA Driver Guide 5.6', 'draft')`,
    )
    .join(",\n  ");
  const choices = positions
    .flatMap((correctAt, i) =>
      [1, 2, 3].map(
        (pos) =>
          `('wa-q-t${i}-c${pos}', 'wa-q-t${i}', ${pos}, 'Choice ${i}-${pos}', ${pos === correctAt}, 'Because.')`,
      ),
    )
    .join(",\n  ");
  return (
    LESSON_SQL.slice(0, LESSON_SQL.indexOf("insert into public.questions")) +
    `insert into public.questions (id, section_id, position, prompt, source, status) values\n  ${questions};\n` +
    `insert into public.choices (id, question_id, position, body, is_correct, explanation) values\n  ${choices};\n`
  );
}

test("failure: every correct answer in the same position is an error; a spread is fine", () => {
  assert.ok(
    rules(lessonWithAnswerPositions([1, 1, 1])).includes(
      "answers.same-position",
    ),
  );
  assert.ok(
    !rules(lessonWithAnswerPositions([1, 2, 3])).includes(
      "answers.same-position",
    ),
  );
  assert.deepEqual(rules(lessonWithAnswerPositions([1, 2, 3])), []);
});

test("warning: one position holding most answers in a bigger lesson", () => {
  assert.ok(
    rules(lessonWithAnswerPositions([1, 1, 1, 1, 1, 1, 2, 3])).includes(
      "answers.skewed",
    ),
  );
});

test("failure: a duplicated position is reported", () => {
  const dup = LESSON_SQL.replace(
    "('wa-q-test-speed-c', 'wa-q-test-speed', 3,",
    "('wa-q-test-speed-c', 'wa-q-test-speed', 2,",
  );
  assert.ok(rules(dup).includes("position.duplicate"));
});

test("failure: a row with a bad id is reported and skipped, not fatal", () => {
  const corpus = load(
    LESSON_SQL.replace("'wa-q-test-beams'", "'Bad Id'").replace(
      "'wa-q-test-beams'",
      "'Bad Id'",
    ),
  );
  assert.ok(
    corpus.loadProblems.some(
      (p) => p.rule === "row.schema" && /ids look like/.test(p.message),
    ),
  );
  assert.ok(corpus.items.has("wa-q-test-speed"));
});

test("failure: a broken file is reported while the other files still load", () => {
  const ws = makeWorkspace();
  writeFileSync(
    join(ws.config.contentDir, "wa-broken.sql"),
    "insert into public.lessons (id) values ('oops",
  );
  const corpus = loadCorpus(ws.config.contentDir);
  assert.ok(
    corpus.loadProblems.some(
      (p) => p.rule === "file.parse" && /wa-broken\.sql/.test(p.message),
    ),
  );
  assert.equal(corpus.lessons.length, 1);
});

test("failure: duplicate ids and orphan rows are reported", () => {
  const orphan = LESSON_SQL.replace(
    "'wa-q-test-beams-c', 'wa-q-test-beams'",
    "'wa-q-test-beams-c', 'wa-q-missing'",
  );
  assert.ok(load(orphan).loadProblems.some((p) => p.rule === "ref.question"));
  const dup = LESSON_SQL.replace(
    "('wa-q-test-beams', 'wa-test-night', 2,",
    "('wa-q-test-speed', 'wa-test-night', 2,",
  );
  assert.ok(load(dup).loadProblems.some((p) => p.rule === "id.duplicate"));
});
