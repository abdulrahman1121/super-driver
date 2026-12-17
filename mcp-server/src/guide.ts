import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { GuideFile, type GuideSection } from "./schemas.ts";

export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolError";
  }
}

// ------------------------------------------------------------------ text helpers
// Quotes are compared after normalizing, so curly quotes, dashes, non-breaking spaces,
// line breaks and capitalization cannot make a real quote look fabricated. Word order
// and every word must still match exactly.
export function normalize(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/ /g, " ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// "WA Driver Guide 5.3, Merging; 5.4, Turning ..." -> ["5.3", "5.4"]
export function extractSectionNumbers(source: string): string[] {
  return [
    ...new Set(
      [...source.matchAll(/\b(\d{1,2}\.\d{1,2})\b/g)].map((m) => m[1]!),
    ),
  ];
}

export function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

// ------------------------------------------------------------------------ guide
export type QuoteResult =
  { found: true; section: GuideSection } | { found: false; reason: string };

export class Guide {
  readonly file: GuideFile;
  readonly hash: string;
  private readonly normalized: Map<GuideSection, string>;

  constructor(file: GuideFile) {
    this.file = file;
    this.hash = sha256(
      file.sections
        .map((s) => `${s.number}\n${s.title}\n${s.text}`)
        .join("\n\n"),
    );
    this.normalized = new Map(file.sections.map((s) => [s, normalize(s.text)]));
  }

  // Reads and validates guide.json. Every failure says what to do about it.
  static load(path: string): Guide {
    let raw: string;
    try {
      raw = readFileSync(path, "utf8");
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      throw new ToolError(
        code === "ENOENT"
          ? `The Driver Guide text is not downloaded yet (looked for ${path}). Run "npm run mcp:fetch-guide" once from the repo root.`
          : `Could not read the guide file ${path}: ${(e as Error).message}`,
      );
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new ToolError(
        `The guide file ${path} is not valid JSON. Delete it and run "npm run mcp:fetch-guide" again.`,
      );
    }
    const parsed = GuideFile.safeParse(json);
    if (!parsed.success) {
      throw new ToolError(
        `The guide file ${path} has the wrong shape (${parsed.error.issues[0]?.path.join(".")}: ${parsed.error.issues[0]?.message}). Run "npm run mcp:fetch-guide" again.`,
      );
    }
    return new Guide(parsed.data);
  }

  // Some numbers appear twice in the guide (both "Other vehicles' blind zones" and
  // "Before you go" are 2.13), so a number maps to a list.
  section(number: string): GuideSection[] {
    return this.file.sections.filter((s) => s.number === number);
  }

  has(number: string): boolean {
    return this.section(number).length > 0;
  }

  verifyQuote(quote: string, sectionNumber: string): QuoteResult {
    const sections = this.section(sectionNumber);
    if (sections.length === 0) {
      return {
        found: false,
        reason: `The guide has no section ${sectionNumber}. Use search_guide to find the right one.`,
      };
    }
    const q = normalize(quote);
    if (q.length < 15 || q.split(" ").length < 3) {
      return {
        found: false,
        reason:
          "The quote is too short to prove anything. Quote at least a full phrase (15+ characters, 3+ words).",
      };
    }
    if (/\.\.\.|…/.test(quote)) {
      return {
        found: false,
        reason:
          "The quote contains an ellipsis. Quote one contiguous passage, exactly as written in the guide.",
      };
    }
    for (const s of sections) {
      if (this.normalized.get(s)!.includes(q))
        return { found: true, section: s };
    }
    // Help the caller fix a near miss: how much of the start of the quote does exist?
    const words = q.split(" ");
    const haystack = sections.map((s) => this.normalized.get(s)!);
    for (let n = words.length - 1; n >= 4; n--) {
      const prefix = words.slice(0, n).join(" ");
      if (haystack.some((h) => h.includes(prefix))) {
        return {
          found: false,
          reason: `The quote is not in section ${sectionNumber}. The first ${n} of ${words.length} words do match, so a later word differs. Copy the passage exactly from get_guide_section.`,
        };
      }
    }
    return {
      found: false,
      reason: `The quote does not appear in section ${sectionNumber}. Copy it exactly from get_guide_section, or check the section number with search_guide.`,
    };
  }

  search(
    query: string,
    limit: number,
  ): { number: string; title: string; score: number; snippet: string }[] {
    const terms = normalize(query)
      .split(" ")
      .filter((t) => t.length > 2);
    if (terms.length === 0) return [];
    const hits = this.file.sections.map((s) => {
      const text = this.normalized.get(s)!;
      const title = normalize(s.title);
      let score = 0;
      for (const t of terms) {
        if (text.includes(t)) score += 1;
        if (title.includes(t)) score += 2;
      }
      const first =
        terms
          .map((t) => text.indexOf(t))
          .filter((i) => i >= 0)
          .sort((a, b) => a - b)[0] ?? 0;
      return {
        number: s.number,
        title: s.title,
        score,
        snippet: text.slice(Math.max(0, first - 60), first + 200),
      };
    });
    return hits
      .filter((h) => h.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
}
