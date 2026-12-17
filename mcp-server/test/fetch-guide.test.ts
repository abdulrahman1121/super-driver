import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// Runs scripts/fetch-guide.ts against a local server that misbehaves on demand.
const page = (n: number) =>
  `<html><body><h2>Chapter 1: Test</h2>${Array.from({ length: n }, (_, i) => `<h3>1.${i}: Section ${i}</h3><p>Text of section ${i}.</p>`).join("")}</body></html>`;

async function run(
  respond: (hit: number) => { status: number; type?: string; body: string },
  existing?: string,
) {
  let hits = 0;
  const server: Server = createServer((_req, res) => {
    const r = respond(++hits);
    res.writeHead(r.status, { "content-type": r.type ?? "text/html" });
    res.end(r.body);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const dir = mkdtempSync(join(tmpdir(), "sd-fetch-"));
  mkdirSync(join(dir, "guide"));
  const guideFile = join(dir, "guide", "guide.json");
  if (existing !== undefined) writeFileSync(guideFile, existing);
  const child = spawn(
    process.execPath,
    [new URL("../scripts/fetch-guide.ts", import.meta.url).pathname],
    {
      env: {
        ...process.env,
        SUPERDRIVER_GUIDE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/guide`,
        SUPERDRIVER_GUIDE_FILE: guideFile,
      },
    },
  );
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  const code = await new Promise<number | null>((ok) => child.on("close", ok));
  server.close();
  return { code, stderr, hits, guideFile };
}

test("a temporary 503 is retried and then the guide is saved", async () => {
  const r = await run((hit) =>
    hit === 1 ? { status: 503, body: "busy" } : { status: 200, body: page(70) },
  );
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.hits, 2);
  assert.match(r.stderr, /retrying/);
  assert.equal(
    JSON.parse(readFileSync(r.guideFile, "utf8")).sections.length,
    70,
  );
});

test("failure: a 404 is not retried and nothing is written", async () => {
  const r = await run(() => ({ status: 404, body: "nope" }));
  assert.equal(r.code, 1);
  assert.equal(r.hits, 1);
  assert.match(r.stderr, /HTTP 404/);
  assert.equal(existsSync(r.guideFile), false);
});

test("failure: a page that is not HTML is refused", async () => {
  const r = await run(() => ({
    status: 200,
    type: "application/pdf",
    body: "%PDF",
  }));
  assert.equal(r.code, 1);
  assert.match(r.stderr, /expected HTML/);
});

test("failure: a changed page layout (too few sections) never replaces a good file", async () => {
  const good = JSON.stringify({ keep: "me" });
  const r = await run(() => ({ status: 200, body: page(3) }), good);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Parsed only 3 sections/);
  assert.equal(readFileSync(r.guideFile, "utf8"), good);
});
