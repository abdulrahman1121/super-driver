import { basename } from "node:path";
import { extractSectionNumbers, type Guide } from "./guide.ts";
import type { LessonNode, Problem } from "./content.ts";

// Checks that need no model: structure, rules from CLAUDE.md "Content rules", and
// whether every cited guide section really exists.

const HTML_TAG = /<\/?[a-zA-Z][^>]*>/;
const MARKDOWN =
  /(\*\*[^*\n]+\*\*)|(^#{1,6}\s)|(\[[^\]\n]+\]\([^)\n]+\))|(^\*\s)/m;

export function validateLesson(
  lesson: LessonNode,
  guide: Guide | undefined,
): Problem[] {
  const out: Problem[] = [];
  const add = (
    severity: Problem["severity"],
    rule: string,
    message: string,
    itemId?: string,
  ) => out.push({ severity, rule, message, lessonId: lesson.id, itemId });

  const checkText = (label: string, text: string, itemId: string) => {
    if (HTML_TAG.test(text))
      add(
        "error",
        "text.markup",
        `${label} contains an HTML tag (content is plain text)`,
        itemId,
      );
    else if (MARKDOWN.test(text))
      add(
        "error",
        "text.markup",
        `${label} contains Markdown (content is plain text)`,
        itemId,
      );
  };

  const checkSource = (label: string, source: string, itemId: string) => {
    const numbers = extractSectionNumbers(source);
    if (numbers.length === 0) {
      add(
        "error",
        "source.no-section",
        `${label} cites no guide section number (source: "${source}")`,
        itemId,
      );
      return;
    }
    if (!guide) return;
    for (const n of numbers) {
      if (!guide.has(n))
        add(
          "error",
          "source.unknown-section",
          `${label} cites guide section ${n}, which does not exist in the guide`,
          itemId,
        );
    }
  };

  if (!guide)
    add(
      "warning",
      "guide.missing",
      'The guide is not loaded, so citations were not checked. Run "npm run mcp:fetch-guide".',
    );
  if (lesson.status !== "draft")
    add(
      "error",
      "status.not-draft",
      `lesson inserts as "${lesson.status}"; content files must insert as draft (publishing is a separate human step)`,
      lesson.id,
    );
  if (basename(lesson.file, ".sql") !== lesson.id)
    add(
      "warning",
      "file.name",
      `file ${lesson.file} is not named after the lesson id ${lesson.id}`,
      lesson.id,
    );
  checkSource("lesson", lesson.source, lesson.id);
  if (lesson.sections.length === 0)
    add("error", "lesson.no-sections", "lesson has no sections", lesson.id);

  const dupes = (label: string, positions: number[], itemId: string) => {
    if (new Set(positions).size !== positions.length)
      add(
        "error",
        "position.duplicate",
        `${label} has two children with the same position`,
        itemId,
      );
  };
  dupes(
    "lesson",
    lesson.sections.map((s) => s.position),
    lesson.id,
  );

  const correctPositions: number[] = [];
  for (const section of lesson.sections) {
    if (section.status !== "draft")
      add(
        "error",
        "status.not-draft",
        `section inserts as "${section.status}", not draft`,
        section.id,
      );
    checkText(`section ${section.id} body`, section.body, section.id);
    checkSource(`section ${section.id}`, section.source, section.id);
    if (section.questions.length === 0)
      add(
        "warning",
        "section.no-questions",
        "section has no check-your-understanding question",
        section.id,
      );
    dupes(
      `section ${section.id}`,
      section.questions.map((q) => q.position),
      section.id,
    );

    for (const q of section.questions) {
      if (q.status !== "draft")
        add(
          "error",
          "status.not-draft",
          `question inserts as "${q.status}", not draft`,
          q.id,
        );
      checkText(`question ${q.id} prompt`, q.prompt, q.id);
      checkSource(`question ${q.id}`, q.source, q.id);
      dupes(
        `question ${q.id}`,
        q.choices.map((c) => c.position),
        q.id,
      );

      if (q.choices.length < 2)
        add(
          "error",
          "question.choice-count",
          `question has ${q.choices.length} choice(s); publish.sql needs at least 2`,
          q.id,
        );
      const correct = q.choices.filter((c) => c.is_correct);
      if (correct.length !== 1)
        add(
          "error",
          "question.correct-count",
          `question has ${correct.length} correct choices; it needs exactly 1`,
          q.id,
        );
      else correctPositions.push(correct[0]!.position);

      const bodies = new Set<string>();
      for (const c of q.choices) {
        checkText(`choice ${c.id}`, c.body, q.id);
        checkText(`choice ${c.id} explanation`, c.explanation, q.id);
        const key = c.body.trim().toLowerCase();
        if (bodies.has(key))
          add("error", "choice.duplicate", `two choices say "${c.body}"`, q.id);
        bodies.add(key);
      }
    }
  }

  // Rule 5: vary the position of the correct choice. (The browser shuffles, but stored order is data we own.)
  if (correctPositions.length >= 3) {
    const counts = new Map<number, number>();
    for (const p of correctPositions) counts.set(p, (counts.get(p) ?? 0) + 1);
    const [topPosition, top] = [...counts.entries()].sort(
      (a, b) => b[1] - a[1],
    )[0]!;
    if (counts.size === 1)
      add(
        "error",
        "answers.same-position",
        `all ${top} correct answers are choice ${topPosition}`,
        lesson.id,
      );
    else if (
      correctPositions.length >= 8 &&
      top / correctPositions.length > 0.5
    ) {
      add(
        "warning",
        "answers.skewed",
        `${top} of ${correctPositions.length} correct answers are choice ${topPosition}`,
        lesson.id,
      );
    }
  }
  return out;
}
