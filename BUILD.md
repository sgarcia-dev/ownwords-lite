# Build round 2: Markdown storage, compare, feedback, titles

Plans (read your part fully, they are the spec):
- Server: /Users/sgarcia/agents/specs/ownwords/tasks/2026-10-23--markdown-and-feedback/results/p1-server-plan.md
- Page:   /Users/sgarcia/agents/specs/ownwords/tasks/2026-10-23--markdown-and-feedback/results/p2-page-plan.md
Architecture and reasons: /Users/sgarcia/agents/specs/ownwords/tasks/2026-10-23--markdown-and-feedback/markdown-and-feedback.md

## Root decisions that override the plans

1. Accept endpoint is generic. Replace p1's `POST /api/title/:slug` with
   `POST /api/accept/:slug`, body `{ "group": "g1", "pick": 2, "etag": "<etag>" }`.
   `pick` is 1-based exactly like `ui.picks` (pick n = options[n-1]). 0 is invalid (400).
   - If the group is exactly the title paragraph: everything in p1 section 2 steps 1 to 6
     (rewrite the `# ` line, rename .md and sidecar, log "Title: <new>"). Reply `{ slug, title }`.
   - Otherwise: replace the group's paragraphs (first..first+count-1, by offsets
     `paras[first].start` to `paras[last].end`) with the option text, remove the group,
     log "Picked version <pick> of <group>: <note>". Reply `{ slug }` (unchanged slug).
   - 409 `{ error: "changed" }` when etag differs. Same lock, temp file plus rename.
   The page only shows a button for the title for now ("Use this title"). It sends
   `{ group: b.id, pick, etag: state.etag }`, not p2's 0-based `option`.
2. `/api/pieces` stays a plain array. `dir` is only in `/api/doc`.
3. The server must keep any extra keys the page writes in ui.json (`compare`, `feedback`): it stores the POST body as is (after checking it is a JSON object, max 1 MB).
4. Default dir `~/Documents/Ownwords Lite`. `OWNWORDS_LITE_HOME` is gone.
5. Versions are append-only for the agent (skill rule). Marks key on the pick index.
6. Plain English UI copy, no em dashes. No new dependencies. No build step.

## Builders and owned files

| Builder | Owns | Starts |
|---|---|---|
| A | lib/md.js, test/md.test.js | now |
| B | server.js, test/server.test.js | after A |
| C | migrate.js, test/migrate.test.js, CONTRACT.md | after A |
| D | public/app.js, public/index.html, public/style.css | now |
| E | public/feedback.js, public/feedback.css, test/feedback.test.js | now |
| F | public/diff.js, public/diff.css, public/timeline.js, test/diff.test.js | now |

Commit only your own files: `git add <files> && git commit -m "<msg>" -- <files>`.
Never touch another builder's files. Never touch ~/Documents. Tests use temp dirs.
