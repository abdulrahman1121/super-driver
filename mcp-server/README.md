# SuperDriver content-review MCP server

An [MCP](https://modelcontextprotocol.io) server that lets an AI model (Claude Code) check SuperDriver lesson content against the official WA Driver Guide, one section or question at a time, and keeps a record of the verdicts. It is the "write-time AI review" step from the project's content verification pipeline (`CLAUDE.md`), built as tools instead of a script.

It was built for TCSS 490, Artifact 3 ("AI inside it"): the model does real work every time it runs.

## Who does what

| The model (Claude)                                                                                | The code (this server)                                                                 |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Reads the item and the guide text it cites                                                        | Finds the lesson content, loads the guide, builds the review packet                    |
| Judges: does the lesson match the guide? Is the marked answer right and every other choice wrong? | Hashes the content, so unchanged content is never reviewed twice                       |
| Chooses the exact quote that proves its verdict                                                   | **Verifies the quote really is in the guide** (the model is never trusted)             |
| Writes the issues and a suggested fix                                                             | Checks structure with zod: one correct choice, plain text, drafts only, real citations |
|                                                                                                   | Rejects stale, malformed or unprovable reviews, and saves the rest                     |

If a verdict is wrong, you can tell where: a bad _quote_ is the code's check failing; a bad _judgment with a real quote_ is the model. A person still approves and publishes (`supabase/publish.sql`). This server never touches the database and never publishes.

## Setup (once)

From the repo root, with Node 24:

```bash
npm run mcp:ci
```

```bash
npm run mcp:fetch-guide
```

The second command downloads the official text-only Driver Guide from dol.wa.gov and saves it as `mcp-server/guide/guide.json` (gitignored: it is DOL's document, so we download it fresh instead of committing a copy). It retries on network errors, and refuses to overwrite a good file if the page layout changed and too few sections parse.

Claude Code picks the server up from `.mcp.json` at the repo root (it asks you to approve it the first time). Start Claude Code from the repo root, then ask it to run the `review-lesson` prompt for a lesson, for example `wa-hazards`. To register it by hand instead:

```bash
claude mcp add superdriver-content -- node mcp-server/src/index.ts
```

## Tools

| Tool                                 | What it does                                                                   | Uses the model?                      |
| ------------------------------------ | ------------------------------------------------------------------------------ | ------------------------------------ |
| `list_lessons`                       | Lessons with counts and review progress                                        | no                                   |
| `get_lesson`                         | One lesson with sections, questions, choices, answers                          | no                                   |
| `validate_lesson`                    | Structure and rule checks, and that every cited guide section exists           | no                                   |
| `get_guide_section` / `search_guide` | Read or search the guide                                                       | no                                   |
| `list_review_queue`                  | Items never reviewed, changed since review, or reviewed against an older guide | no                                   |
| `get_review_packet`                  | The item, its lesson context, the cited guide text, the content hash           | no                                   |
| `verify_quote`                       | Dry-run a quote against a guide section                                        | no                                   |
| `submit_review`                      | Save a verdict, only if every quote is verified                                | **the verdict comes from the model** |

There is also a prompt, `review-lesson`, that walks the model through a whole lesson.

A review is `accurate`, `inaccurate` (needs quotes, issues and a suggested fix) or `unverifiable` (needs an issue saying what is missing). Reviews are saved in `mcp-server/reviews/<lessonId>.json`, the latest one per item, like the planned `content_reviews` table.

## Choices made here

- **Citations are section numbers, not page numbers.** The text-only guide has no pages. A quote is verified inside the section it names (`5.6`), which is stricter than searching the whole guide.
- **Content is read straight from `supabase/content/*.sql`** with a small parser (`src/sql.ts`), so no Docker or database is needed and a review can run before anything is seeded. The parser accepts only the insert shape our files use and fails loudly otherwise; a test checks it against the real files (13 lessons, 63 sections, 176 questions, 651 choices).
- **The review hash ignores positions** and the order of choices, so re-ordering answers does not cost a re-review. Any change to wording, an answer flag or an explanation does.
- **The guide hash is stored with each review**, so downloading a new edition re-queues everything.
- **Fresh reads on every call** for lesson files (edit a file, the next call sees it); the guide is cached until its file changes.
- Node 24 runs the TypeScript directly (type stripping), so there is no build step. `erasableSyntaxOnly` in `tsconfig.json` keeps the code inside what Node can strip.

## What can fail, and what happens

| Failure                                                                                | Result                                                                            |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Guide not downloaded, unreadable, not JSON, wrong shape                                | Tool error saying to run `npm run mcp:fetch-guide`; lesson-only tools still work  |
| Guide download: timeout, 429, 5xx                                                      | Retries 3 times with backoff; a 4xx or non-HTML answer stops at once              |
| Guide page layout changes                                                              | Fewer than 60 sections parse: the script refuses to overwrite the good file       |
| A lesson file does not parse, or a row has the wrong shape                             | Reported as a problem with file and line; the other files still load              |
| Model quotes text that is not in the guide (also ellipses, tiny quotes, wrong section) | Whole review rejected, with a reason and how far the quote matched; nothing saved |
| Model sends the wrong shape (for example `inaccurate` without a fix)                   | Rejected with every problem listed at once                                        |
| Lesson text changes after the packet was read                                          | Rejected as stale; fetch the packet again                                         |
| Same review submitted twice (a retry)                                                  | Replaces the earlier one: still one record per item                               |
| Review file corrupt or in an unknown format                                            | Refuses to read or write it, and never overwrites it                              |
| Crash while saving                                                                     | Written to a temp file and renamed, so no half-written file                       |
| Unknown id or bad arguments                                                            | Tool error; the server keeps running                                              |
| Anything unexpected                                                                    | Logged to stderr, generic error returned, the process does not crash              |

## Commands (from the repo root)

```bash
npm run mcp:test
```

```bash
npm run mcp:typecheck
```

The tests use small fixtures (no network, no downloaded guide) and the end-to-end ones start the real server and talk to it over stdio like Claude Code does.

## Known limits

- **Not run with a real model yet.** The tests and a real-data run drive the server with a scripted client; the first run with Claude Code is for a person to do and look at.
- The model's judgment is only as good as the guide text it reads; tables and images in the guide are flattened to text, so a rule that lives only in a picture cannot be checked.
- A person must still check a flagged item against the guide; a verdict is not an approval.
- Reviews are local files, not yet a database table (`content_reviews`).
- `submit_review` writes with no lock; one server per reviews folder is assumed (the usual case with stdio).
