// Downloads the official WA Driver Guide (text-only edition) and saves it as
// mcp-server/guide/guide.json. Run once: npm run mcp:fetch-guide
// The file is gitignored on purpose: the guide is DOL's document, so we download it
// fresh instead of committing a copy.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseGuideHtml } from "../src/guide-html.ts";
import { loadConfig } from "../src/config.ts";
import { GuideFile } from "../src/schemas.ts";

const URL_ =
  process.env.SUPERDRIVER_GUIDE_URL ??
  "https://dol.wa.gov/driver-licenses-and-permits/driver-training-and-testing/driver-guides/washington-state-driver-guide-text-only";
// If the page is restructured and we parse far fewer sections, refuse to overwrite a good file.
const MIN_SECTIONS = 60;

async function fetchWithRetry(url: string, attempts = 3): Promise<string> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(30_000),
        headers: { "user-agent": "superdriver-mcp-guide-fetch" },
      });
      if (res.status === 429 || res.status >= 500)
        throw new Error(`HTTP ${res.status} (will retry)`);
      if (!res.ok)
        throw Object.assign(new Error(`HTTP ${res.status}`), { fatal: true });
      const type = res.headers.get("content-type") ?? "";
      if (!type.includes("text/html"))
        throw Object.assign(new Error(`expected HTML, got "${type}"`), {
          fatal: true,
        });
      return await res.text();
    } catch (e) {
      lastError = e;
      if ((e as { fatal?: boolean }).fatal || attempt === attempts) break;
      const wait = 1000 * 2 ** (attempt - 1);
      console.error(
        `attempt ${attempt} failed (${(e as Error).message}); retrying in ${wait} ms`,
      );
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw new Error(
    `Could not download the guide: ${(lastError as Error).message}`,
  );
}

try {
  const config = loadConfig();
  const html = await fetchWithRetry(URL_);
  const sections = parseGuideHtml(html);
  if (sections.length < MIN_SECTIONS) {
    throw new Error(
      `Parsed only ${sections.length} sections (expected at least ${MIN_SECTIONS}). The page layout may have changed; the existing guide file was not touched.`,
    );
  }
  const file = GuideFile.parse({
    version: 1,
    sourceUrl: URL_,
    fetchedAt: new Date().toISOString(),
    sections,
  });

  mkdirSync(dirname(config.guideFile), { recursive: true });
  const tmp = `${config.guideFile}.tmp`;
  writeFileSync(tmp, JSON.stringify(file, null, 1));
  renameSync(tmp, config.guideFile); // atomic: a crash never leaves half a file
  console.log(`Saved ${sections.length} sections to ${config.guideFile}`);
} catch (e) {
  console.error(`fetch-guide failed: ${(e as Error).message}`);
  process.exit(1);
}
