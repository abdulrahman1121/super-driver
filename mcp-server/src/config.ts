import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type Config = {
  contentDir: string;
  guideFile: string;
  reviewsDir: string;
};

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(here, "..");

// Every path can be overridden with an environment variable (the tests use this).
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    contentDir: resolve(
      env.SUPERDRIVER_CONTENT_DIR ??
        resolve(packageRoot, "../supabase/content"),
    ),
    guideFile: resolve(
      env.SUPERDRIVER_GUIDE_FILE ?? resolve(packageRoot, "guide/guide.json"),
    ),
    reviewsDir: resolve(
      env.SUPERDRIVER_REVIEWS_DIR ?? resolve(packageRoot, "reviews"),
    ),
  };
}
