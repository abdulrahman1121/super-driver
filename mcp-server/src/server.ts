import { statSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { Config } from "./config.ts";
import { loadCorpus, type Corpus, type Item } from "./content.ts";
import { extractSectionNumbers, Guide, ToolError } from "./guide.ts";
import { ReviewStore, reviewState } from "./reviews.ts";
import {
  ItemId,
  Review,
  ReviewSubmission,
  ReviewSubmissionShape,
  SectionNumber,
} from "./schemas.ts";
import { validateLesson } from "./validate.ts";

// What each side is responsible for (also written up in mcp-server/README.md):
//   MODEL: reads the packet, judges whether the lesson text matches the guide, and
//          chooses the exact quote that proves its verdict.
//   CODE:  finds the content, loads the guide, hashes content, checks structure,
//          verifies that the quote really is in the guide, stores the review, and
//          decides what still needs a review. Code never trusts a quote.
// A person still approves and publishes (supabase/publish.sql). This server never
// touches the database and never publishes anything.

const json = (value: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
});
const failure = (message: string): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text: message }],
});

// Wraps every tool: known problems become a readable tool error, surprises are logged
// and reported without leaking internals, and nothing can crash the server process.
function safe<A>(
  name: string,
  fn: (args: A) => CallToolResult | Promise<CallToolResult>,
) {
  return async (args: A): Promise<CallToolResult> => {
    try {
      return await fn(args);
    } catch (e) {
      if (e instanceof ToolError) return failure(e.message);
      console.error(`[superdriver-mcp] ${name} crashed:`, e);
      return failure(
        `Unexpected error in ${name}. Details were written to the server's stderr log.`,
      );
    }
  };
}

class Context {
  readonly config: Config;
  readonly reviews: ReviewStore;
  private guideCache: { mtimeMs: number; guide: Guide } | undefined;

  constructor(config: Config) {
    this.config = config;
    this.reviews = new ReviewStore(config.reviewsDir);
  }

  // Lesson files are small, so they are re-read on every call: edit a file and the next call sees it.
  corpus(): Corpus {
    return loadCorpus(this.config.contentDir);
  }

  // The guide is cached until the file changes on disk.
  guide(): Guide {
    let mtimeMs = 0;
    try {
      mtimeMs = statSync(this.config.guideFile).mtimeMs;
    } catch {
      this.guideCache = undefined;
    }
    if (!this.guideCache || this.guideCache.mtimeMs !== mtimeMs) {
      this.guideCache = { mtimeMs, guide: Guide.load(this.config.guideFile) };
    }
    return this.guideCache.guide;
  }

  maybeGuide(): Guide | undefined {
    try {
      return this.guide();
    } catch (e) {
      if (e instanceof ToolError) return undefined;
      throw e;
    }
  }
}

function lessonOrThrow(corpus: Corpus, lessonId: string) {
  const lesson = corpus.lessons.find((l) => l.id === lessonId);
  if (!lesson)
    throw new ToolError(
      `No lesson "${lessonId}". Known lessons: ${corpus.lessons.map((l) => l.id).join(", ") || "(none loaded)"}.`,
    );
  return lesson;
}

function itemOrThrow(corpus: Corpus, itemId: string): Item {
  const item = corpus.items.get(itemId);
  if (!item)
    throw new ToolError(
      `No section or question with id "${itemId}". Use get_lesson or list_review_queue to see valid ids.`,
    );
  return item;
}

const REVIEW_RULES = `How to review:
- Compare the item with the cited guide sections below. Judge only against the guide text, never from memory.
- section: every factual claim in the body (numbers, distances, who has right-of-way, what is allowed) must be supported.
- question: the choice marked is_correct must be right per the guide, every other choice must be wrong per the guide, every explanation must be accurate, and the prompt must have one defensible answer.
- verdict "accurate": everything checks out. Quote the guide passage(s) that support the key claims.
- verdict "inaccurate": something conflicts with the guide. Quote the passage that contradicts it, list each problem in "issues" and give "suggestedFix".
- verdict "unverifiable": the guide does not say enough to judge. Explain what is missing in "issues".
- Quotes must be exact and contiguous (no ellipses). submit_review checks each one against the guide and rejects any that is not found, so never invent or paraphrase a quote.
- A person approves and publishes afterwards; your verdict does not publish anything.`;

export function createServer(config: Config): McpServer {
  const ctx = new Context(config);
  const server = new McpServer({
    name: "superdriver-content",
    version: "0.1.0",
  });

  server.registerTool(
    "list_lessons",
    {
      title: "List lessons",
      description:
        "List every lesson in supabase/content with counts and how much of it has been reviewed against the guide.",
      annotations: { readOnlyHint: true },
    },
    safe("list_lessons", () => {
      const corpus = ctx.corpus();
      const guide = ctx.maybeGuide();
      const lessons = corpus.lessons.map((l) => {
        const items = [...corpus.items.values()].filter(
          (i) => i.lessonId === l.id,
        );
        const states = {
          never_reviewed: 0,
          content_changed: 0,
          guide_changed: 0,
          up_to_date: 0,
        };
        if (guide) {
          const file = ctx.reviews.read(l.id);
          for (const item of items)
            states[reviewState(item, file.reviews[item.id], guide.hash)]++;
        }
        return {
          id: l.id,
          position: l.position,
          title: l.title,
          file: l.file,
          sections: l.sections.length,
          questions: l.sections.reduce((n, s) => n + s.questions.length, 0),
          reviewStates: guide
            ? states
            : "unknown: guide not downloaded (run npm run mcp:fetch-guide)",
        };
      });
      return json({ lessons, loadProblems: corpus.loadProblems });
    }),
  );

  server.registerTool(
    "get_lesson",
    {
      title: "Get a lesson",
      description:
        "Return one lesson with all its sections, questions and choices (including which choice is correct and each explanation).",
      inputSchema: { lessonId: ItemId },
      annotations: { readOnlyHint: true },
    },
    safe("get_lesson", ({ lessonId }: { lessonId: string }) =>
      json(lessonOrThrow(ctx.corpus(), lessonId)),
    ),
  );

  server.registerTool(
    "validate_lesson",
    {
      title: "Validate a lesson's structure",
      description:
        "Run the checks that need no AI: exactly one correct choice, unique positions, plain text only, drafts only, varied answer positions, and that every cited guide section exists. Returns errors and warnings.",
      inputSchema: { lessonId: ItemId },
      annotations: { readOnlyHint: true },
    },
    safe("validate_lesson", ({ lessonId }: { lessonId: string }) => {
      const corpus = ctx.corpus();
      const lesson = lessonOrThrow(corpus, lessonId);
      const issues = validateLesson(lesson, ctx.maybeGuide());
      const fileProblems = corpus.loadProblems.filter((p) => !p.lessonId);
      const errors =
        issues.filter((i) => i.severity === "error").length +
        fileProblems.filter((p) => p.severity === "error").length;
      return json({
        lessonId,
        ok: errors === 0,
        errors,
        warnings: issues.filter((i) => i.severity === "warning").length,
        issues,
        loadProblems: fileProblems,
      });
    }),
  );

  server.registerTool(
    "get_guide_section",
    {
      title: "Get a guide section",
      description:
        'Return the full text of a Driver Guide section by number, for example "5.6". The number 2.13 exists twice in the guide, so a list is returned.',
      inputSchema: { number: SectionNumber },
      annotations: { readOnlyHint: true },
    },
    safe("get_guide_section", ({ number }: { number: string }) => {
      const sections = ctx.guide().section(number);
      if (sections.length === 0)
        throw new ToolError(
          `The guide has no section ${number}. Use search_guide to find the right one.`,
        );
      return json(sections);
    }),
  );

  server.registerTool(
    "search_guide",
    {
      title: "Search the guide",
      description:
        "Keyword search over the Driver Guide. Use it when a lesson cites the wrong section or none. Returns section numbers with a snippet.",
      inputSchema: {
        query: z.string().trim().min(3).max(200),
        limit: z.number().int().min(1).max(10).default(5),
      },
      annotations: { readOnlyHint: true },
    },
    safe("search_guide", ({ query, limit }: { query: string; limit: number }) =>
      json(ctx.guide().search(query, limit)),
    ),
  );

  server.registerTool(
    "get_review_packet",
    {
      title: "Get a review packet",
      description:
        "Everything needed to review one section or question: the item, its lesson context, the guide text of every section it cites, the content hash to send back, and any earlier review. Start here for each item.",
      inputSchema: { itemId: ItemId },
      annotations: { readOnlyHint: true },
    },
    safe("get_review_packet", ({ itemId }: { itemId: string }) => {
      const corpus = ctx.corpus();
      const item = itemOrThrow(corpus, itemId);
      const guide = ctx.guide();
      const lesson = lessonOrThrow(corpus, item.lessonId);
      const source = item.node.source;
      const cited = extractSectionNumbers(source);
      const previous = ctx.reviews.get(item);
      return json({
        itemId,
        kind: item.kind,
        lessonId: lesson.id,
        lessonTitle: lesson.title,
        contentHash: item.hash,
        guideHash: guide.hash,
        reviewState: reviewState(item, previous, guide.hash),
        item:
          item.kind === "section"
            ? { title: item.node.title, body: item.node.body, source }
            : {
                prompt: item.node.prompt,
                source,
                choices: item.node.choices.map((c) => ({
                  id: c.id,
                  body: c.body,
                  is_correct: c.is_correct,
                  explanation: c.explanation,
                })),
              },
        context:
          item.kind === "question"
            ? {
                sectionTitle: item.section.title,
                sectionBody: item.section.body,
              }
            : undefined,
        citedGuideSections: cited.flatMap((n) => guide.section(n)),
        citedButMissing: cited.filter((n) => !guide.has(n)),
        previousReview: previous,
        instructions: REVIEW_RULES,
      });
    }),
  );

  server.registerTool(
    "verify_quote",
    {
      title: "Check a quote against the guide",
      description:
        "Check, without saving anything, whether a quote appears exactly in a guide section. Use it to test a quote before submit_review.",
      inputSchema: {
        guideSection: SectionNumber,
        quote: z.string().min(1).max(1500),
      },
      annotations: { readOnlyHint: true },
    },
    safe(
      "verify_quote",
      ({ guideSection, quote }: { guideSection: string; quote: string }) =>
        json(ctx.guide().verifyQuote(quote, guideSection)),
    ),
  );

  server.registerTool(
    "submit_review",
    {
      title: "Submit a review verdict",
      description:
        "Save a verdict for one section or question. Every quote is verified against the guide text and the whole submission is rejected if any quote is not found, if the shape is wrong, or if the content changed since get_review_packet. Saves to reviews/<lessonId>.json. Submitting again replaces the previous review.",
      inputSchema: ReviewSubmissionShape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    safe("submit_review", (raw: unknown) => {
      const parsed = ReviewSubmission.safeParse(raw);
      if (!parsed.success) {
        throw new ToolError(
          "The review was not saved:\n" +
            parsed.error.issues
              .map((i) => `- ${i.path.join(".") || "review"}: ${i.message}`)
              .join("\n"),
        );
      }
      const r = parsed.data;
      const corpus = ctx.corpus();
      const item = itemOrThrow(corpus, r.itemId);
      if (r.contentHash !== item.hash) {
        throw new ToolError(
          "The review was not saved: this item changed since you called get_review_packet, so the verdict may describe old text. Call get_review_packet again and re-check.",
        );
      }
      const guide = ctx.guide();
      const failures: string[] = [];
      r.evidence.forEach((e, i) => {
        const result = guide.verifyQuote(e.quote, e.guideSection);
        if (!result.found)
          failures.push(
            `- evidence[${i}] (section ${e.guideSection}): ${result.reason}`,
          );
      });
      if (failures.length > 0)
        throw new ToolError(
          "The review was not saved because a quote could not be verified:\n" +
            failures.join("\n"),
        );

      const review: Review = Review.parse({
        itemId: item.id,
        kind: item.kind,
        lessonId: item.lessonId,
        verdict: r.verdict,
        evidence: r.evidence,
        issues: r.issues,
        suggestedFix: r.suggestedFix,
        contentHash: item.hash,
        guideHash: guide.hash,
        reviewer: r.reviewer,
        reviewedAt: new Date().toISOString(),
      });
      ctx.reviews.put(review);
      return json({
        saved: true,
        review,
        next: "A person still has to approve and publish this lesson (supabase/publish.sql).",
      });
    }),
  );

  server.registerTool(
    "list_review_queue",
    {
      title: "List items that need a review",
      description:
        "List sections and questions with no review, whose text changed since the last review, or whose review predates a new guide download. Items with an up-to-date review are skipped, so unchanged content is never reviewed twice.",
      inputSchema: {
        lessonId: ItemId.optional(),
        limit: z.number().int().min(1).max(100).default(25),
      },
      annotations: { readOnlyHint: true },
    },
    safe(
      "list_review_queue",
      ({ lessonId, limit }: { lessonId?: string; limit: number }) => {
        const corpus = ctx.corpus();
        if (lessonId) lessonOrThrow(corpus, lessonId);
        const guide = ctx.guide();
        const counts = {
          never_reviewed: 0,
          content_changed: 0,
          guide_changed: 0,
          up_to_date: 0,
        };
        const queue: {
          itemId: string;
          kind: string;
          lessonId: string;
          state: string;
        }[] = [];
        for (const item of corpus.items.values()) {
          if (lessonId && item.lessonId !== lessonId) continue;
          const state = reviewState(
            item,
            ctx.reviews.read(item.lessonId).reviews[item.id],
            guide.hash,
          );
          counts[state]++;
          if (state !== "up_to_date")
            queue.push({
              itemId: item.id,
              kind: item.kind,
              lessonId: item.lessonId,
              state,
            });
        }
        return json({
          counts,
          queue: queue.slice(0, limit),
          truncated: queue.length > limit,
        });
      },
    ),
  );

  server.registerPrompt(
    "review-lesson",
    {
      title: "Review a lesson against the Driver Guide",
      description:
        "Walk through every unreviewed section and question of one lesson.",
      argsSchema: { lessonId: ItemId },
    },
    ({ lessonId }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Review the SuperDriver lesson "${lessonId}" against the official WA Driver Guide using the superdriver-content tools.
1. validate_lesson ${lessonId} and note any errors.
2. list_review_queue for ${lessonId}.
3. For each queued item: get_review_packet, judge it against the cited guide text only, then submit_review with exact quotes. If a quote is rejected, fix it using get_guide_section and try again; never guess.
4. Finish with a short report: counts per verdict, every "inaccurate" or "unverifiable" item with its issues and suggested fix. Do not edit lesson files; a person decides and publishes.`,
          },
        },
      ],
    }),
  );

  return server;
}
