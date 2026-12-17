import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ToolError } from "./guide.ts";
import { Review, ReviewFile } from "./schemas.ts";
import type { Item } from "./content.ts";

export type ReviewState =
  "never_reviewed" | "content_changed" | "guide_changed" | "up_to_date";

// One JSON file per lesson: reviews/<lessonId>.json. It plays the role of the
// planned `content_reviews` table: the latest review per item, keyed by item id.
export class ReviewStore {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  private path(lessonId: string): string {
    return join(this.dir, `${lessonId}.json`);
  }

  read(lessonId: string): ReviewFile {
    const path = this.path(lessonId);
    let raw: string;
    try {
      raw = readFileSync(path, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT")
        return { version: 1, reviews: {} };
      throw new ToolError(`Cannot read ${path}: ${(e as Error).message}`);
    }
    try {
      return ReviewFile.parse(JSON.parse(raw));
    } catch {
      // Never overwrite a file we cannot understand: that would destroy someone's reviews.
      throw new ToolError(
        `${path} is corrupt or has an unknown format. Fix or delete it by hand; nothing was changed.`,
      );
    }
  }

  // Replaces the previous review of the same item, so submitting twice is harmless.
  // The write goes to a temp file first and is renamed into place, so a crash never
  // leaves a half-written file.
  put(review: Review): void {
    const file = this.read(review.lessonId);
    file.reviews[review.itemId] = review;
    mkdirSync(this.dir, { recursive: true });
    const path = this.path(review.lessonId);
    const tmp = `${path}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(file, null, 2) + "\n");
      renameSync(tmp, path);
    } catch (e) {
      throw new ToolError(
        `Could not save the review to ${path}: ${(e as Error).message}`,
      );
    }
  }

  get(item: Item): Review | undefined {
    return this.read(item.lessonId).reviews[item.id];
  }
}

export function reviewState(
  item: Item,
  review: Review | undefined,
  guideHash: string,
): ReviewState {
  if (!review) return "never_reviewed";
  if (review.contentHash !== item.hash) return "content_changed";
  if (review.guideHash !== guideHash) return "guide_changed";
  return "up_to_date";
}
