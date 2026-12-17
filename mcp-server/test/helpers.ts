import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Config } from "../src/config.ts";

// A tiny lesson: 1 section, 2 questions, correct answers at positions 2 and 3.
export const LESSON_SQL = `
-- Lesson: Test lesson (WA Driver Guide 5.6).
insert into public.lessons (id, position, title, summary, source, status) values
  ('wa-test', 1, 'Test lesson', 'A test lesson.', 'WA Driver Guide 5.6', 'draft')
on conflict (id) do update set title = excluded.title;

insert into public.sections (id, lesson_id, position, title, body, source, status) values
  ('wa-test-night', 'wa-test', 1, 'Night driving',
   E'At night, drive at a speed that lets you stop within the glow of your headlights.\\n\\nIt''s harder to see.',
   'WA Driver Guide 5.6, Night driving', 'draft')
on conflict (id) do update set title = excluded.title;

insert into public.questions (id, section_id, position, prompt, source, status) values
  ('wa-q-test-speed', 'wa-test-night', 1, 'How fast should you drive at night?', 'WA Driver Guide 5.6, Night driving', 'draft'),
  ('wa-q-test-beams', 'wa-test-night', 2, 'When may you use high beams?', 'WA Driver Guide 5.6, Night driving', 'draft')
on conflict (id) do update set prompt = excluded.prompt;

insert into public.choices (id, question_id, position, body, is_correct, explanation) values
  ('wa-q-test-speed-a', 'wa-q-test-speed', 1, 'As fast as the limit', false, 'No. You must be able to stop in your headlight glow.'),
  ('wa-q-test-speed-b', 'wa-q-test-speed', 2, 'Slow enough to stop within your headlights', true, 'Right. About 400 feet.'),
  ('wa-q-test-speed-c', 'wa-q-test-speed', 3, 'Any speed with the radio off', false, 'No. Speed is what matters.'),
  ('wa-q-test-beams-a', 'wa-q-test-beams', 1, 'Always', false, 'No. Not with oncoming traffic.'),
  ('wa-q-test-beams-b', 'wa-q-test-beams', 2, 'Never', false, 'No. Use them when nobody is coming.'),
  ('wa-q-test-beams-c', 'wa-q-test-beams', 3, 'When there are no oncoming vehicles', true, 'Right.')
on conflict (id) do update set body = excluded.body;
`;

export const GUIDE_TEXT_56 =
  "It’s harder to see at night, and you should:\nDrive at a speed that will allow you to stop within the glow of your headlights (usually 400 feet).\nUse your high beams whenever there are no oncoming vehicles.";

export function guideJson(text56 = GUIDE_TEXT_56) {
  return {
    version: 1,
    sourceUrl: "https://example.test/guide",
    fetchedAt: "2026-01-01T00:00:00.000Z",
    sections: [
      {
        number: "5.6",
        title: "Road and driving conditions",
        chapter: "Chapter 5",
        text: text56,
      },
      {
        number: "5.7",
        title: "Vehicle failures",
        chapter: "Chapter 5",
        text: "If a tire blows out, grip the steering wheel firmly and keep the vehicle going straight.",
      },
    ],
  };
}

export type Workspace = { config: Config; root: string; lessonFile: string };

export function makeWorkspace(
  opts: { lessonSql?: string; guide?: object | null } = {},
): Workspace {
  const root = mkdtempSync(join(tmpdir(), "sd-mcp-"));
  const contentDir = join(root, "content");
  mkdirSync(contentDir);
  const lessonFile = join(contentDir, "wa-test.sql");
  writeFileSync(lessonFile, opts.lessonSql ?? LESSON_SQL);
  const guideFile = join(root, "guide", "guide.json");
  if (opts.guide !== null) {
    mkdirSync(join(root, "guide"));
    writeFileSync(guideFile, JSON.stringify(opts.guide ?? guideJson()));
  }
  return {
    root,
    lessonFile,
    config: { contentDir, guideFile, reviewsDir: join(root, "reviews") },
  };
}

// Starts the real server as a child process and talks to it over stdio, exactly as Claude Code would.
export async function startClient(config: Config) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [new URL("../src/index.ts", import.meta.url).pathname],
    env: {
      ...(process.env as Record<string, string>),
      SUPERDRIVER_CONTENT_DIR: config.contentDir,
      SUPERDRIVER_GUIDE_FILE: config.guideFile,
      SUPERDRIVER_REVIEWS_DIR: config.reviewsDir,
    },
    stderr: "pipe",
  });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: { type: string; text: string }[];
    };
    const text = r.content[0]!.text;
    // Tests read many different response shapes, so the parsed JSON is deliberately loosely typed.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { isError: !!r.isError, text, json: () => JSON.parse(text) as any };
  };
  return { client, call, close: () => client.close() };
}
