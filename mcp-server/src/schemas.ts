import { z } from "zod";

// ---------------------------------------------------------------- content rows
// These mirror the columns of the four content tables (supabase/migrations). They are
// strict on purpose: a new or misspelled column in a lesson file is reported, not ignored.

const id = z
  .string()
  .regex(
    /^wa-[a-z0-9]+(-[a-z0-9]+)*$/,
    "ids look like wa-some-key (lowercase, digits, dashes)",
  );
const text = z.string().trim().min(1, "must not be empty");
const position = z.number().int().min(1);
const status = z.enum(["draft", "ai_reviewed", "published"]);

export const LessonRow = z.strictObject({
  id,
  position,
  title: text,
  summary: text,
  source: text,
  status,
});
export const SectionRow = z.strictObject({
  id,
  lesson_id: id,
  position,
  title: text,
  body: text,
  source: text,
  status,
});
export const QuestionRow = z.strictObject({
  id,
  section_id: id,
  position,
  prompt: text,
  source: text,
  status,
});
export const ChoiceRow = z.strictObject({
  id,
  question_id: id,
  position,
  body: text,
  is_correct: z.boolean(),
  explanation: text,
});

export type LessonRow = z.infer<typeof LessonRow>;
export type SectionRow = z.infer<typeof SectionRow>;
export type QuestionRow = z.infer<typeof QuestionRow>;
export type ChoiceRow = z.infer<typeof ChoiceRow>;

// ------------------------------------------------------------------- the guide
export const GuideSection = z.strictObject({
  number: z.string().regex(/^\d{1,2}\.\d{1,2}$/),
  title: z.string(),
  chapter: z.string(),
  text: z.string().min(1),
});
export const GuideFile = z.strictObject({
  version: z.literal(1),
  sourceUrl: z.url(),
  fetchedAt: z.iso.datetime(),
  sections: z.array(GuideSection).min(1),
});
export type GuideSection = z.infer<typeof GuideSection>;
export type GuideFile = z.infer<typeof GuideFile>;

// ---------------------------------------------------------------------- reviews
export const Verdict = z.enum(["accurate", "inaccurate", "unverifiable"]);
export type Verdict = z.infer<typeof Verdict>;

export const ItemId = z.string().regex(/^wa-[a-z0-9]+(-[a-z0-9]+)*$/);
export const SectionNumber = z
  .string()
  .regex(/^\d{1,2}\.\d{1,2}$/, 'a guide section number like "5.6"');

export const Evidence = z.strictObject({
  guideSection: SectionNumber,
  quote: z.string().trim().min(1).max(1500),
});
export type Evidence = z.infer<typeof Evidence>;

// What the model sends to submit_review. The cross-field rules live in .superRefine
// so one parse gives the model a complete list of what to fix.
export const ReviewSubmissionShape = z.strictObject({
  itemId: ItemId,
  contentHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/, "copy contentHash from get_review_packet"),
  verdict: Verdict,
  evidence: z.array(Evidence).max(6).default([]),
  issues: z.array(z.string().trim().min(1).max(600)).max(20).default([]),
  suggestedFix: z.string().trim().min(1).max(2000).optional(),
  reviewer: z.string().trim().min(1).max(80).default("unknown"),
});

export const ReviewSubmission = ReviewSubmissionShape.superRefine((r, ctx) => {
  const need = (cond: boolean, path: string, message: string) => {
    if (!cond) ctx.addIssue({ code: "custom", path: [path], message });
  };
  if (r.verdict === "accurate" || r.verdict === "inaccurate") {
    need(
      r.evidence.length > 0,
      "evidence",
      `a "${r.verdict}" verdict needs at least one exact quote from the guide`,
    );
  }
  if (r.verdict === "inaccurate") {
    need(
      r.issues.length > 0,
      "issues",
      "an inaccurate verdict needs at least one issue",
    );
    need(
      !!r.suggestedFix,
      "suggestedFix",
      "an inaccurate verdict needs a suggested fix",
    );
  }
  if (r.verdict === "unverifiable") {
    need(
      r.issues.length > 0,
      "issues",
      "an unverifiable verdict needs an issue saying what could not be checked",
    );
  }
});
export type ReviewSubmission = z.infer<typeof ReviewSubmission>;

export const Review = z.strictObject({
  itemId: ItemId,
  kind: z.enum(["section", "question"]),
  lessonId: ItemId,
  verdict: Verdict,
  evidence: z.array(Evidence),
  issues: z.array(z.string()),
  suggestedFix: z.string().optional(),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
  guideHash: z.string().regex(/^[0-9a-f]{64}$/),
  reviewer: z.string(),
  reviewedAt: z.iso.datetime(),
});
export type Review = z.infer<typeof Review>;

export const ReviewFile = z.strictObject({
  version: z.literal(1),
  reviews: z.record(ItemId, Review),
});
export type ReviewFile = z.infer<typeof ReviewFile>;
