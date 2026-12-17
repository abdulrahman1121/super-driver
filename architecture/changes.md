# Architecture changes

Newest first. Each entry says what changed, why, and where the decision is recorded.

## 2026-12-17: MCP server for AI review of lesson content (built)

- New `mcp-server/` (TypeScript, zod, runs on Node 24 without a build step): tools that let Claude Code review each section and question against the official Driver Guide. The server verifies every quote the model gives against the guide, hashes content so unchanged items are never re-reviewed, and saves verdicts to `mcp-server/reviews/*.json`. It reads the lesson files directly and never touches the database or publishes.
- Why: this is the write-time review step planned since 2026-11-03, built as tools instead of a script so the model's part (judging, choosing quotes) and the code's part (checking, storing, skipping) are separate and testable. Also the project's TCSS 490 Artifact 3.
- Settles two open decisions: the guide text lives in a downloaded, gitignored `guide.json` (not committed), and the reviewer runs locally through Claude Code (not an Edge Function). Citations are section numbers, because the text-only guide has no page numbers.
- Found by running it: nothing wrong in the 13 lessons. Every cited guide section exists (an early version of the guide parser missed 3 sections, and the validator exposed that).
- Not changed: the database, RLS, grants, the app, `publish.sql`. The `ai_reviewed` status, the `content_reviews` table and the hash-triggered return to `draft` are still planned (section 3 of `data-flow.md`).
- Verified: 40 tests (parser, guide, validation, hashes, end-to-end over stdio, the download script against a local server that fails on demand); a deliberately broken quote check was caught by 4 tests. Not verified: a run with a real model in Claude Code.
- Decisions log: see the 2026-12-17 rows in `CLAUDE.md`. Diagrams: sections 1, 3 and 10 of `data-flow.md`.

## 2026-11-15: Every lesson in its own file, `seed.sql` removed (built)

- Lessons 1 to 4 moved out of `supabase/seed.sql` into `supabase/content/` (one file per lesson, named after the lesson ID), `seed.sql` was deleted, and `[db.seed] sql_paths` in `supabase/config.toml` now loads only `./content/*.sql`. A content fingerprint query (`supabase/tools/content-fingerprint.sql`) was added to prove that moves like this change no data.
- Why: the first four lessons should follow the same layout as lessons 5 to 13, so lesson PRs do not collide and there is no special case.
- Verified: the fingerprint is identical before and after the split (903 rows), on throwaway databases and on a real `db:reset`; the 22 database tests pass; the fingerprint notices a changed character, a changed position, a flipped answer flag and a missing row, and ignores publish status.
- Data flow: unchanged. Only the source files of the content moved. Hosted still has lessons 1 to 4 in the old stored order (debt #16), and pasting a file for an already-published lesson into the hosted editor unpublishes it.
- Decisions log: see the 2026-11-15 rows in `CLAUDE.md`.

## 2026-11-15: Choices shuffled in the browser on every lesson visit (built)

- Each question's choices are shuffled in the browser with a new random seed every time the lesson is entered (also on client-side navigation), not again on "Try again". The choices are hidden until the seed is ready, so nothing jumps, and a repeat-click guard ignores clicks while an answer is being checked.
- Why: every correct answer in lessons 1 to 4 was the first choice, so picking the first option always won. The shuffle fixes that for every lesson and any stored order.
- Not changed: grading still goes by choice id through `check_choice`, and the hosted database was not patched, so hosted lessons 1 to 4 still store the correct answer first (debt #16). In `seed.sql` the correct answers of lessons 1 to 4 are now spread across positions, which only affects databases built from scratch.
- Verified on a production build in a scratch copy and in a real browser: different orders on every load and on re-entry, a stable order through answers and "Try again", one request per double click, and Retry working after a forced network failure.
- Decisions log: see the 2026-11-15 rows in `CLAUDE.md`. Diagrams: section 9 of `data-flow.md`.

## 2026-11-14: One content file per lesson, publish only named lessons, lessons 5 to 13 drafted (built)

- `npm run db:reset` now loads `supabase/seed.sql` and then every file in `supabase/content/` (`[db.seed] sql_paths` in `supabase/config.toml`). Each new lesson is its own file, so lesson changes do not collide and re-running one file does not reset the others to `draft`.
- `supabase/publish.sql` publishes only the lessons named in its list. The committed file has an empty list and refuses to run, so publishing one checked lesson can no longer publish other unchecked drafts. It also refuses an unknown lesson ID and checks the one-correct-choice and two-choices rules only for the named lessons. Checked locally on 2026-11-13 with six rolled-back cases (empty list, typo, one lesson only, broken question, broken question in an unnamed lesson, one-choice question).
- Lessons 5 to 13 (9 lessons, 159 questions) were drafted from the official text-only guide (dol.wa.gov, © 2025) by AI agents, then fact-checked and corrected by a second, independent AI agent per lesson. A script confirmed every quote the agents cited appears word for word in the guide. No person has checked them yet; they stay `draft` until one does.
- Why: the per-lesson files and scoped publish were decided on 2026-11-11 (see the Lesson plan in `CLAUDE.md`); the lessons are Collins's V1 content assignment. The AI check is not the planned reviewer pipeline (no `content_reviews` table, no content hash); it was a one-off to ship the content quickly.
- Diagrams: section 3 note in `data-flow.md` updated.

## 2026-11-11: Content split into per-lesson files with a scoped publish step (planned, since built on 2026-11-14)

- Each lesson group will live in its own SQL file in `supabase/content/` (for example `wa-traffic-signs.sql`) instead of one growing `supabase/seed.sql`, and publishing will be limited to the lessons named instead of every row.
- Why: `supabase/publish.sql` publishes every row, so publishing one checked lesson would publish every unchecked draft with it; pasting all of `seed.sql` into the hosted SQL editor sets live rows back to `draft`; and one shared file makes every lessons PR collide.
- Not built: how `db:reset` loads the files (`[db.seed] sql_paths` in `supabase/config.toml` already accepts a list and glob patterns), how the scoped publish receives lesson IDs, and whether the four live lessons move out of `seed.sql`. See section 3 of `data-flow.md`.
- Decided the same day, content only (no data-flow change): the lesson scope, all driving content plus one short license lesson.
- Decisions log: see the 2026-11-11 rows in `CLAUDE.md`.
- Update 2026-11-14: everything under "Not built" above was built; see the entry above this one.

## 2026-11-08: Learning slice built: lessons, graded checks, localStorage progress (built)

- Four content tables (`lessons`, `sections`, `questions`, `choices`) with RLS (published rows only) and column grants (the browser cannot read `is_correct`, `explanation` or `status`, except `questions.status`). `check_choice` is a `SECURITY DEFINER` function that grades one choice and returns right or wrong plus the explanation. Questions belong to a section (decided option A). Migration `20261108120000_learning_content.sql`.
- Next.js pages read published content on the server through a typed Supabase client with an 8 second timeout and one retry. The browser calls `check_choice` directly. Progress is stored in localStorage only (best result per question).
- Content is four unreviewed WA lessons (17 questions) seeded as drafts; `supabase/publish.sql` is the human publish gate.
- Why: an urgent demo of the learning feature on a working full-stack site. Several parts are deliberate shortcuts, listed under "Temporary shortcuts and debt" in `CLAUDE.md`: localStorage-only progress, no AI review, no content hash, no rate limit on `check_choice`.
- Found by testing, not by design: a policy that reads another table is checked against the caller's column privileges (so `questions.status` is granted); supabase-js retries stacked with ours made failures take over a minute; the error page needed `retry()`, not `reset()`.
- Decisions log: see the 2026-11-08 rows in `CLAUDE.md`. Diagrams: sections 1, 3, 6, 7 updated and section 9 added in `data-flow.md`.

## 2026-11-07: Scenario puzzles stored as a scene description (planned)

- A scenario is a `jsonb` scene description (road layout, vehicles, signs, signals) drawn by one generic SVG renderer. The solution is kept out of the scene and lives in `choices`, behind the column privileges that hide `is_correct`.
- Every scene has a `schema_version`, a required text description, and labels on each vehicle and sign. Bad data is handled in layers: write-time validation, a basic database check, a render-time fallback to the text description, and re-approval after any edit.
- Why: scenarios become data, not code, so content can grow without new components, and accessibility and validation rules live in one place.
- Not built: nothing exists yet. See section 8 of `data-flow.md`. Open: how scenarios attach to questions, and the rendering approach.
- Decisions log: see the 2026-11-07 scenario row in `CLAUDE.md`.

## 2026-11-07: Browser roles locked out of new objects by default (built)

- First migration (`20261108050310_secure_default_privileges.sql`): new tables, sequences and functions in `public` grant nothing to `anon` or `authenticated`. Plus a pgTAP guard test (`npm run db:test`) that fails if a table lacks RLS, an answer column is readable by the browser, or a function is callable without being allow-listed.
- Why: Supabase's defaults grant the browser roles everything on new tables, so an anonymous visitor could read and delete rows. A forgotten grant should fail closed.
- Verified: the guard failed 4 of 8 checks before the migration and passed after it; four deliberate mistakes were each caught. See section 7 of `data-flow.md`.
- Decisions log: see the 2026-11-07 secure-by-default row in `CLAUDE.md`.

## 2026-11-07: Architecture folder created

- Added `architecture/` with the overview, user flows, and a draft data model.
- Why: a standing project rule is to keep a visual, incrementally updated picture of data flow.
- State at this date: only the dev environment is **built** (Next.js app on the stock starter page, local Supabase in Docker, not connected to each other). Everything else is **planned** from the 2026-11-03 decisions.

## 2026-11-07: Answer choices become their own table

- Choices for a question live in a separate `choices` table instead of a `jsonb` column on `questions`. Status: decided (still **planned**, not built).
- Why: integrity matters, and the correct answer must not be readable in the browser's network tab. A `jsonb` column cannot hide one field inside it.
- How the answer is hidden: decided (option A, still **planned**): `is_correct` and `explanation` live on `choices`, the browser roles can only select safe columns, and a server-side function grades. It was tested on throwaway tables against local Supabase on 2026-11-07, and no leak was found through REST, SQL, `pg_stats` or Realtime. See the practice test flow in `data-flow.md` and the findings in `CLAUDE.md`.
- Also changed that day: `enable_anonymous_sign_ins` is now `true` in `supabase/config.toml`, so guest sign-in works locally (**built**, verified with a real sign-in).
- Decisions log: see the 2026-11-07 `choices` row in `CLAUDE.md`.

## 2026-11-05: Scaffold and local Supabase

- Next.js app at the repo root with `src/`, Tailwind, ESLint + Prettier; Supabase CLI as a project dependency; `supabase/` initialized. Local stack verified on 2026-11-07.
- Decisions log: see the 2026-11-03 and 2026-11-05 rows in `CLAUDE.md`.

## 2026-11-03: Initial architecture decided (planned)

- Content in Supabase tables with a `draft` → `ai_reviewed` → `published` workflow, anonymous guest sign-ins, localStorage as a pending-saves queue, and report-a-problem via webhook, email, and GitHub issues.
- Decisions log: see the 2026-11-03 rows in `CLAUDE.md`.
