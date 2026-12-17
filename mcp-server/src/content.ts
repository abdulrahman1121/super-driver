import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { sha256, ToolError } from "./guide.ts";
import { parseInserts, SqlParseError, type Row } from "./sql.ts";
import { ChoiceRow, LessonRow, QuestionRow, SectionRow } from "./schemas.ts";

export type Problem = {
  severity: "error" | "warning";
  rule: string;
  message: string;
  lessonId?: string;
  itemId?: string;
};

export type QuestionNode = QuestionRow & { choices: ChoiceRow[] };
export type SectionNode = SectionRow & { questions: QuestionNode[] };
export type LessonNode = LessonRow & { file: string; sections: SectionNode[] };

export type Item =
  | {
      kind: "section";
      id: string;
      lessonId: string;
      hash: string;
      node: SectionNode;
    }
  | {
      kind: "question";
      id: string;
      lessonId: string;
      hash: string;
      node: QuestionNode;
      section: SectionNode;
    };

export type Corpus = {
  lessons: LessonNode[];
  items: Map<string, Item>;
  loadProblems: Problem[];
};

// The review hash covers exactly what a reviewer judges, and nothing else.
// Positions are left out on purpose: re-ordering choices must not trigger a new review.
// Choices are sorted by id so the hash does not depend on the order in the file.
export function sectionHash(s: SectionRow): string {
  return sha256(
    JSON.stringify({
      kind: "section",
      title: s.title,
      body: s.body,
      source: s.source,
    }),
  );
}
export function questionHash(q: QuestionNode): string {
  const choices = [...q.choices]
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((c) => ({
      id: c.id,
      body: c.body,
      is_correct: c.is_correct,
      explanation: c.explanation,
    }));
  return sha256(
    JSON.stringify({
      kind: "question",
      prompt: q.prompt,
      source: q.source,
      choices,
    }),
  );
}

type Parsed<T> = { file: string; row: T };

export function loadCorpus(dir: string): Corpus {
  let files: string[];
  try {
    files = readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort();
  } catch (e) {
    throw new ToolError(
      `Cannot read the lesson files in ${dir}: ${(e as Error).message}`,
    );
  }
  if (files.length === 0)
    throw new ToolError(`No .sql lesson files found in ${dir}.`);

  const problems: Problem[] = [];
  const lessons: Parsed<LessonRow>[] = [];
  const sections: Parsed<SectionRow>[] = [];
  const questions: Parsed<QuestionRow>[] = [];
  const choices: Parsed<ChoiceRow>[] = [];

  const take = <T>(
    file: string,
    table: string,
    rows: Row[],
    schema: {
      safeParse(v: unknown):
        | { success: true; data: T }
        | {
            success: false;
            error: { issues: { path: PropertyKey[]; message: string }[] };
          };
    },
    into: Parsed<T>[],
  ) => {
    for (const row of rows) {
      const r = schema.safeParse(row);
      if (r.success) into.push({ file, row: r.data });
      else {
        const why = r.error.issues
          .map((i) => `${i.path.map(String).join(".") || "row"}: ${i.message}`)
          .join("; ");
        problems.push({
          severity: "error",
          rule: "row.schema",
          itemId: typeof row.id === "string" ? row.id : undefined,
          message: `${basename(file)}: ${table} row ${String(row.id ?? "?")} is invalid (${why})`,
        });
      }
    }
  };

  for (const file of files) {
    let inserts;
    try {
      inserts = parseInserts(readFileSync(join(dir, file), "utf8"), file);
    } catch (e) {
      if (e instanceof SqlParseError) {
        problems.push({
          severity: "error",
          rule: "file.parse",
          message: e.message,
        });
        continue; // one broken file must not hide the other twelve
      }
      throw new ToolError(`Cannot read ${file}: ${(e as Error).message}`);
    }
    for (const ins of inserts) {
      if (ins.table === "lessons")
        take(file, "lessons", ins.rows, LessonRow, lessons);
      else if (ins.table === "sections")
        take(file, "sections", ins.rows, SectionRow, sections);
      else if (ins.table === "questions")
        take(file, "questions", ins.rows, QuestionRow, questions);
      else if (ins.table === "choices")
        take(file, "choices", ins.rows, ChoiceRow, choices);
      else
        problems.push({
          severity: "warning",
          rule: "file.unknown-table",
          message: `${file}:${ins.line}: insert into unknown table "${ins.table}" was ignored`,
        });
    }
  }

  // Assemble the tree, reporting duplicate ids and rows whose parent does not exist.
  const seen = new Set<string>();
  const unique = <T extends { id: string }>(list: Parsed<T>[]): Parsed<T>[] =>
    list.filter(({ row, file }) => {
      if (seen.has(row.id)) {
        problems.push({
          severity: "error",
          rule: "id.duplicate",
          itemId: row.id,
          message: `${basename(file)}: duplicate id ${row.id}`,
        });
        return false;
      }
      seen.add(row.id);
      return true;
    });

  const lessonNodes = new Map<string, LessonNode>();
  for (const { row, file } of unique(lessons))
    lessonNodes.set(row.id, { ...row, file, sections: [] });

  const sectionNodes = new Map<string, SectionNode>();
  for (const { row, file } of unique(sections)) {
    const parent = lessonNodes.get(row.lesson_id);
    if (!parent) {
      problems.push({
        severity: "error",
        rule: "ref.lesson",
        itemId: row.id,
        message: `${basename(file)}: section ${row.id} points to unknown lesson ${row.lesson_id}`,
      });
      continue;
    }
    const node: SectionNode = { ...row, questions: [] };
    parent.sections.push(node);
    sectionNodes.set(row.id, node);
  }

  const questionNodes = new Map<string, QuestionNode>();
  for (const { row, file } of unique(questions)) {
    const parent = sectionNodes.get(row.section_id);
    if (!parent) {
      problems.push({
        severity: "error",
        rule: "ref.section",
        itemId: row.id,
        message: `${basename(file)}: question ${row.id} points to unknown section ${row.section_id}`,
      });
      continue;
    }
    const node: QuestionNode = { ...row, choices: [] };
    parent.questions.push(node);
    questionNodes.set(row.id, node);
  }

  for (const { row, file } of unique(choices)) {
    const parent = questionNodes.get(row.question_id);
    if (!parent) {
      problems.push({
        severity: "error",
        rule: "ref.question",
        itemId: row.id,
        message: `${basename(file)}: choice ${row.id} points to unknown question ${row.question_id}`,
      });
      continue;
    }
    parent.choices.push(row);
  }

  const lessonList = [...lessonNodes.values()].sort(
    (a, b) => a.position - b.position || (a.id < b.id ? -1 : 1),
  );
  const items = new Map<string, Item>();
  for (const lesson of lessonList) {
    lesson.sections.sort((a, b) => a.position - b.position);
    for (const section of lesson.sections) {
      section.questions.sort((a, b) => a.position - b.position);
      items.set(section.id, {
        kind: "section",
        id: section.id,
        lessonId: lesson.id,
        hash: sectionHash(section),
        node: section,
      });
      for (const question of section.questions) {
        question.choices.sort((a, b) => a.position - b.position);
        items.set(question.id, {
          kind: "question",
          id: question.id,
          lessonId: lesson.id,
          hash: questionHash(question),
          node: question,
          section,
        });
      }
    }
  }
  return { lessons: lessonList, items, loadProblems: problems };
}
