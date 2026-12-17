import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  guideJson,
  LESSON_SQL,
  makeWorkspace,
  startClient,
} from "./helpers.ts";

const QUOTE =
  "Drive at a speed that will allow you to stop within the glow of your headlights";
const accurate = (
  packet: { contentHash: string },
  itemId: string,
  quote = QUOTE,
) => ({
  itemId,
  contentHash: packet.contentHash,
  verdict: "accurate",
  evidence: [{ guideSection: "5.6", quote }],
  reviewer: "test-model",
});

test("the server exposes the tools and the review prompt", async () => {
  const ws = makeWorkspace();
  const { client, close } = await startClient(ws.config);
  try {
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "get_guide_section",
      "get_lesson",
      "get_review_packet",
      "list_lessons",
      "list_review_queue",
      "search_guide",
      "submit_review",
      "validate_lesson",
      "verify_quote",
    ]);
    assert.deepEqual(
      (await client.listPrompts()).prompts.map((p) => p.name),
      ["review-lesson"],
    );
  } finally {
    await close();
  }
});

test("happy path: packet, verified quote, saved review, queue empties, resubmitting is idempotent", async () => {
  const ws = makeWorkspace();
  const { call, close } = await startClient(ws.config);
  try {
    assert.equal(
      (await call("list_review_queue", { lessonId: "wa-test" })).json().counts
        .never_reviewed,
      3,
    );

    const packet = (
      await call("get_review_packet", { itemId: "wa-q-test-speed" })
    ).json();
    assert.equal(packet.kind, "question");
    assert.equal(packet.citedGuideSections[0].number, "5.6");
    assert.equal(
      packet.item.choices.find((c: { is_correct: boolean }) => c.is_correct)
        .body,
      "Slow enough to stop within your headlights",
    );

    const saved = await call(
      "submit_review",
      accurate(packet, "wa-q-test-speed"),
    );
    assert.equal(saved.isError, false, saved.text);
    assert.equal(saved.json().review.verdict, "accurate");

    const onDisk = JSON.parse(
      readFileSync(join(ws.config.reviewsDir, "wa-test.json"), "utf8"),
    );
    assert.equal(Object.keys(onDisk.reviews).length, 1);
    assert.equal(
      onDisk.reviews["wa-q-test-speed"].contentHash,
      packet.contentHash,
    );

    const counts = (
      await call("list_review_queue", { lessonId: "wa-test" })
    ).json().counts;
    assert.deepEqual([counts.up_to_date, counts.never_reviewed], [1, 2]);

    await call("submit_review", accurate(packet, "wa-q-test-speed"));
    assert.equal(
      Object.keys(
        JSON.parse(
          readFileSync(join(ws.config.reviewsDir, "wa-test.json"), "utf8"),
        ).reviews,
      ).length,
      1,
    );
  } finally {
    await close();
  }
});

test("failure: a fabricated quote is rejected and nothing is saved", async () => {
  const ws = makeWorkspace();
  const { call, close } = await startClient(ws.config);
  try {
    const packet = (
      await call("get_review_packet", { itemId: "wa-q-test-speed" })
    ).json();
    const r = await call(
      "submit_review",
      accurate(
        packet,
        "wa-q-test-speed",
        "Always drive exactly 25 miles per hour at night in Washington",
      ),
    );
    assert.equal(r.isError, true);
    assert.match(r.text, /quote could not be verified/);
    assert.equal(existsSync(join(ws.config.reviewsDir, "wa-test.json")), false);
  } finally {
    await close();
  }
});

test("failure: wrong shape returns every problem at once", async () => {
  const ws = makeWorkspace();
  const { call, close } = await startClient(ws.config);
  try {
    const packet = (
      await call("get_review_packet", { itemId: "wa-q-test-speed" })
    ).json();
    const r = await call("submit_review", {
      itemId: "wa-q-test-speed",
      contentHash: packet.contentHash,
      verdict: "inaccurate",
    });
    assert.equal(r.isError, true);
    assert.match(r.text, /evidence/);
    assert.match(r.text, /issues/);
    assert.match(r.text, /suggestedFix/);
  } finally {
    await close();
  }
});

test("failure: a review of text that changed after the packet is rejected as stale", async () => {
  const ws = makeWorkspace();
  const { call, close } = await startClient(ws.config);
  try {
    const packet = (
      await call("get_review_packet", { itemId: "wa-q-test-speed" })
    ).json();
    writeFileSync(
      ws.lessonFile,
      LESSON_SQL.replace(
        "How fast should you drive at night?",
        "How fast should you go after dark?",
      ),
    );
    const r = await call("submit_review", accurate(packet, "wa-q-test-speed"));
    assert.equal(r.isError, true);
    assert.match(r.text, /changed since/);
  } finally {
    await close();
  }
});

test("an edit sends only that item back to the queue, and a new guide download re-queues everything", async () => {
  const ws = makeWorkspace();
  const { call, close } = await startClient(ws.config);
  try {
    for (const id of ["wa-test-night", "wa-q-test-speed", "wa-q-test-beams"]) {
      const packet = (await call("get_review_packet", { itemId: id })).json();
      assert.equal(
        (await call("submit_review", accurate(packet, id))).isError,
        false,
      );
    }
    assert.equal(
      (await call("list_review_queue", {})).json().counts.up_to_date,
      3,
    );

    writeFileSync(
      ws.lessonFile,
      LESSON_SQL.replace(
        "When may you use high beams?",
        "When can you use high beams?",
      ),
    );
    const afterEdit = (await call("list_review_queue", {})).json();
    assert.deepEqual(
      afterEdit.queue.map((q: { itemId: string; state: string }) => [
        q.itemId,
        q.state,
      ]),
      [["wa-q-test-beams", "content_changed"]],
    );

    writeFileSync(
      ws.config.guideFile,
      JSON.stringify(guideJson(`${QUOTE} (usually 400 feet). New edition.`)),
    );
    const afterGuide = (await call("list_review_queue", {})).json();
    assert.equal(afterGuide.counts.guide_changed, 2);
    assert.equal(afterGuide.counts.content_changed, 1);
  } finally {
    await close();
  }
});

test("failure: unknown ids and bad arguments return an error, and the server keeps working", async () => {
  const ws = makeWorkspace();
  const { call, close } = await startClient(ws.config);
  try {
    const unknown = await call("get_review_packet", { itemId: "wa-q-nope" });
    assert.equal(unknown.isError, true);
    assert.match(unknown.text, /No section or question/);
    assert.equal(
      (await call("get_lesson", { lessonId: "wa-nope" })).isError,
      true,
    );
    assert.equal(
      (await call("get_guide_section", { number: "5" })).isError,
      true,
    );
    assert.equal(
      (await call("get_guide_section", { number: "9.9" })).isError,
      true,
    );
    assert.equal((await call("list_lessons")).isError, false); // still alive
  } finally {
    await close();
  }
});

test("failure: a corrupt review file is never overwritten", async () => {
  const ws = makeWorkspace();
  const { call, close } = await startClient(ws.config);
  try {
    const packet = (
      await call("get_review_packet", { itemId: "wa-q-test-speed" })
    ).json();
    const other = (
      await call("get_review_packet", { itemId: "wa-q-test-beams" })
    ).json();
    await call("submit_review", accurate(packet, "wa-q-test-speed"));
    const path = join(ws.config.reviewsDir, "wa-test.json");
    writeFileSync(path, "{ corrupt");
    const r = await call("submit_review", accurate(other, "wa-q-test-beams"));
    assert.equal(r.isError, true);
    assert.match(r.text, /corrupt/);
    const again = await call("get_review_packet", {
      itemId: "wa-q-test-beams",
    });
    assert.equal(again.isError, true); // reads refuse too, loudly, instead of pretending there are no reviews
    assert.match(again.text, /corrupt/);
    assert.equal(readFileSync(path, "utf8"), "{ corrupt");
  } finally {
    await close();
  }
});

test("failure: without the guide, guide tools explain how to get it and lesson tools still work", async () => {
  const ws = makeWorkspace({ guide: null });
  const { call, close } = await startClient(ws.config);
  try {
    const r = await call("get_guide_section", { number: "5.6" });
    assert.equal(r.isError, true);
    assert.match(r.text, /fetch-guide/);
    const lessons = (await call("list_lessons")).json();
    assert.match(lessons.lessons[0].reviewStates, /guide not downloaded/);
    const v = (await call("validate_lesson", { lessonId: "wa-test" })).json();
    assert.equal(v.ok, true);
    assert.ok(
      v.issues.some((i: { rule: string }) => i.rule === "guide.missing"),
    );
  } finally {
    await close();
  }
});

test("verify_quote and search_guide help the model find evidence", async () => {
  const ws = makeWorkspace();
  const { call, close } = await startClient(ws.config);
  try {
    assert.equal(
      (await call("verify_quote", { guideSection: "5.6", quote: QUOTE })).json()
        .found,
      true,
    );
    assert.equal(
      (await call("verify_quote", { guideSection: "5.7", quote: QUOTE })).json()
        .found,
      false,
    );
    assert.equal(
      (await call("search_guide", { query: "tire blows out" })).json()[0]
        .number,
      "5.7",
    );
  } finally {
    await close();
  }
});
