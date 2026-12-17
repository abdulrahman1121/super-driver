import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  extractSectionNumbers,
  Guide,
  normalize,
  ToolError,
} from "../src/guide.ts";
import { parseGuideHtml } from "../src/guide-html.ts";
import { GuideFile } from "../src/schemas.ts";
import { guideJson } from "./helpers.ts";

const guide = new Guide(GuideFile.parse(guideJson()));

test("normalize ignores curly quotes, case, dashes, nbsp and line breaks", () => {
  assert.equal(
    normalize("It’s  HARDER to\nsee — ok"),
    "it's harder to see - ok",
  );
});

test("extractSectionNumbers reads every cited number once", () => {
  assert.deepEqual(
    extractSectionNumbers(
      "WA Driver Guide 5.3, Merging; 5.4, Turning; 5.3 again, 1.12",
    ),
    ["5.3", "5.4", "1.12"],
  );
  assert.deepEqual(extractSectionNumbers("no numbers here (c) 2025"), []);
});

test("verifyQuote accepts an exact quote, even across a line break and curly quote", () => {
  const r = guide.verifyQuote(
    "it's harder to see at night, and you should: drive at a speed that will allow you to stop",
    "5.6",
  );
  assert.equal(r.found, true);
});

test("verifyQuote rejects a fabricated quote and says how far it matched", () => {
  const r = guide.verifyQuote(
    "Drive at a speed that will allow you to stop within 200 feet of anything",
    "5.6",
  );
  assert.equal(r.found, false);
  assert.match(
    (r as { reason: string }).reason,
    /first \d+ of \d+ words do match/,
  );
});

test("verifyQuote rejects ellipses, tiny quotes and unknown sections", () => {
  assert.match(
    (
      guide.verifyQuote(
        "drive at a speed ... glow of your headlights",
        "5.6",
      ) as { reason: string }
    ).reason,
    /ellipsis/,
  );
  assert.match(
    (guide.verifyQuote("at night", "5.6") as { reason: string }).reason,
    /too short/,
  );
  assert.match(
    (
      guide.verifyQuote("a perfectly long quote about nothing", "9.9") as {
        reason: string;
      }
    ).reason,
    /no section 9\.9/,
  );
});

test("a quote from section 5.7 is not accepted as evidence from section 5.6", () => {
  assert.equal(
    guide.verifyQuote(
      "grip the steering wheel firmly and keep the vehicle going straight",
      "5.6",
    ).found,
    false,
  );
  assert.equal(
    guide.verifyQuote(
      "grip the steering wheel firmly and keep the vehicle going straight",
      "5.7",
    ).found,
    true,
  );
});

test("the guide hash changes when the guide text changes", () => {
  const other = new Guide(
    GuideFile.parse(
      guideJson("Totally different text about night driving and headlights."),
    ),
  );
  assert.notEqual(guide.hash, other.hash);
});

test("failure: Guide.load explains a missing file, bad JSON and a wrong shape", () => {
  const dir = mkdtempSync(join(tmpdir(), "sd-guide-"));
  assert.throws(
    () => Guide.load(join(dir, "nope.json")),
    (e: unknown) => e instanceof ToolError && /fetch-guide/.test(e.message),
  );
  writeFileSync(join(dir, "bad.json"), "{ not json");
  assert.throws(() => Guide.load(join(dir, "bad.json")), /not valid JSON/);
  writeFileSync(
    join(dir, "shape.json"),
    JSON.stringify({ version: 1, sections: [] }),
  );
  assert.throws(() => Guide.load(join(dir, "shape.json")), /wrong shape/);
});

test("parseGuideHtml finds h3 sections, colon-less headings, h4 sections and duplicate numbers", () => {
  const html = `<html><body><nav><h3>On this page</h3></nav><main>
    <h2>Chapter 2: Vehicles</h2>
    <h3>2.8: Braking</h3><p>Brake <b>smoothly</b>.</p><ul><li>Step one</li><li>Step two</li></ul>
    <h4>2.9: Accelerating</h4><p>Accelerate gently.</p>
    <h3>2.13: Blind zones</h3><p>Check your mirrors.</p>
    <h3>2.13: Before you go</h3><p>Buckle up.</p>
    <h2>Chapter 4: Roads</h2>
    <h3>4.14 Turning</h3><h4>Left turns</h4><p>Signal first.</p>
    <footer><p>Footer junk</p></footer></main></body></html>`;
  const sections = parseGuideHtml(html);
  assert.deepEqual(
    sections.map((s) => s.number),
    ["2.8", "2.9", "2.13", "2.13", "4.14"],
  );
  assert.equal(sections[0]!.text, "Brake smoothly.\nStep one\nStep two");
  assert.equal(sections[4]!.chapter, "Chapter 4: Roads");
  assert.equal(sections[4]!.text, "Left turns\nSignal first.");
  assert.ok(
    !sections.some((s) => /Footer junk|On this page/.test(s.text + s.title)),
  );
});
