import { HTMLElement, TextNode, parse, type Node } from "node-html-parser";
import type { GuideSection } from "./schemas.ts";

// Turns the dol.wa.gov "text-only" guide page into numbered sections.
// Page structure (checked 2026-12-17): <h2>Chapter N: ...</h2> starts a chapter and
// <h3>N.M: Title</h3> starts a section; everything until the next h2/h3 is its text.
// There are no page numbers in this edition, so a section number is the citation.

const SKIP = new Set([
  "script",
  "style",
  "noscript",
  "nav",
  "header",
  "footer",
  "aside",
  "form",
  "button",
  "svg",
]);
const BLOCK = new Set([
  "p",
  "li",
  "ul",
  "ol",
  "div",
  "table",
  "thead",
  "tbody",
  "tr",
  "td",
  "th",
  "dl",
  "dt",
  "dd",
  "section",
  "article",
  "blockquote",
  "details",
  "summary",
  "figure",
  "figcaption",
  "caption",
  "br",
]);
const HEADING = /^h[1-6]$/;
const SECTION_HEADING = /^(\d{1,2}\.\d{1,2})(?::\s*|\s+)(\p{Lu}.*)$/u;

type Line =
  | { kind: "heading"; level: number; text: string }
  | { kind: "text"; text: string };

function clean(s: string): string {
  return s
    .replace(/ |&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function collect(root: Node): Line[] {
  const lines: Line[] = [];
  let buffer = "";
  const flush = () => {
    const t = clean(buffer);
    if (t) lines.push({ kind: "text", text: t });
    buffer = "";
  };

  const walk = (node: Node) => {
    if (node instanceof TextNode) {
      buffer += node.text;
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    const tag = node.tagName?.toLowerCase() ?? "";
    if (SKIP.has(tag)) return;
    if (HEADING.test(tag)) {
      flush();
      const text = clean(node.text);
      if (text) lines.push({ kind: "heading", level: Number(tag[1]), text });
      return;
    }
    const isBlock = BLOCK.has(tag);
    if (isBlock) flush();
    for (const child of node.childNodes) walk(child);
    if (isBlock) flush();
  };

  walk(root);
  flush();
  return lines;
}

export function parseGuideHtml(html: string): GuideSection[] {
  const lines = collect(parse(html));
  const sections: GuideSection[] = [];
  let chapter = "";
  let current: {
    number: string;
    title: string;
    chapter: string;
    text: string[];
  } | null = null;

  const close = () => {
    if (current && current.text.length > 0) {
      sections.push({
        number: current.number,
        title: current.title,
        chapter: current.chapter,
        text: current.text.join("\n"),
      });
    }
    current = null;
  };

  for (const line of lines) {
    if (line.kind === "text") {
      current?.text.push(line.text);
      continue;
    }
    if (line.level === 2) {
      close();
      chapter = line.text;
      continue;
    }
    // Most sections are <h3>N.M: Title</h3>, but a few are written "4.14 Turning"
    // (no colon) or as <h4> (2.9 and 2.10), so any h3 to h5 that starts like a section number opens one.
    const m =
      line.level >= 3 && line.level <= 5
        ? SECTION_HEADING.exec(line.text)
        : null;
    if (m) {
      close();
      current = { number: m[1]!, title: m[2]!, chapter, text: [] };
    } else if (current) {
      current.text.push(line.text); // an ordinary sub-heading inside the section
    }
  }
  close();
  return sections;
}
