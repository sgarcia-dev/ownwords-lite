# Ownwords Lite contract

Zero npm dependencies. Node 26. Plain browser scripts, no build, no CDN.
Design and reasons: /Users/sgarcia/agents/specs/ownwords/tasks/2026-10-23--markdown-and-feedback/markdown-and-feedback.md

## Files

`<dir>` is `node server.js [dir]`, else `OWNWORDS_DIR`, else `~/Documents/Ownwords Lite`.

| Path | Writer |
|---|---|
| `<dir>/<slug>.md` | the user and the agent. The first `# ` line is the title. |
| `<dir>/.ownwords/<slug>/versions.json` | the agent |
| `<dir>/.ownwords/<slug>/ui.json` | the page, through the server |
| `<dir>/.ownwords/<slug>/history/<YYYYMMDD-HHMMSS-mmm>.md` | the server |

- Slug: `[a-z0-9-]+`. Other names in `<dir>` are ignored.
- One writer per file. One exception: accept (see HTTP) writes the .md, renames it and its folder, and edits versions.json.
- Code: `lib/md.js` (pure parsing, matching, slugs), `server.js`, `migrate.js` (old `doc.json` layout to this one), `public/`.

## versions.json

```json
{ "groups": [ { "id": "g1", "original": "<exact paragraphs, blank line between>",
                "options": [ { "text": "", "note": "" } ] } ],
  "log": [ { "at": "<ISO time>", "note": "" } ] }
```

- `original` must match the .md paragraphs it replaces (see Paragraph rules).
- Option `text` is the replacement for the whole group, same number of paragraphs or not.
- Ids are never reused. The agent only appends: new groups, new options, new log entries.
- Title group: `original` is the `# ` line, options are plain titles.
- A group whose `original` no longer matches is stale. It is listed in `doc.stale`, not shown in the text.
- Bad entries are dropped (`cleanVersions`). A file that does not parse keeps the last good one.

## ui.json

Written by the page. The server stores the POST body as is (a JSON object, max 1 MB), so unknown keys survive.

```json
{ "selection": null,
  "picks": { "g1": 2 },
  "compare": { "g1": { "on": true, "base": 0 } },
  "feedback": [ { "id": "", "block": "g1", "version": 2, "quote": "text or null",
                  "before": "up to 24 chars", "start": 0, "score": 1,
                  "note": "", "set": "", "at": "<ISO time>" } ] }
```

- `selection`: null or the page's current text selection.
- `picks`: group id to version. 1-based: `n` shows `options[n-1]`. 0 shows the .md text.
- `compare`: per group. `on` shows a diff against version `base` (0 is the .md text, n is `options[n-1]`).
- `feedback`: marks. `score` is -2, -1, 1 or 2 (dislike or like, strong or not). `version` is the pick the mark was made on. `quote` null marks the whole version. `block` is a group id or `p<index>`. `before` and `start` help find the quote again. `set` groups marks from one vote.
- Missing or unparsable file: the server serves `{ "selection": null, "picks": {} }`.

## HTTP

Server: `127.0.0.1:4646`, env `PORT`. Static files from `public/` (`OWNWORDS_LITE_PUBLIC` overrides).

**GET /api/pieces** returns `[{ slug, title, updated }]`, newest first. `title` is the first `# ` text, else the slug. `updated` is the .md mtime (ISO).

**GET /api/doc/:slug** returns (404 `{error:"no such piece"}`, 304 on matching If-None-Match):
```json
{ "doc": { "title": "",
           "blocks": [ { "id": "g1|p3", "kind": "h1|h2|h3|p|code", "text": "",
                         "options": [ { "text": "", "note": "" } ], "title": true } ],
           "stale": [ { "id": "g2", "original": "", "options": [ { "text": "", "note": "" } ] } ],
           "log": [ { "at": "", "note": "" } ] },
  "ui": { "selection": null, "picks": {} },
  "etag": "", "history": [ { "file": "", "at": "", "note": "" } ],
  "dir": "/abs/path/to/folder" }
```
- `options` and `title` appear only when set. A group block has `id` = group id, kind of its paragraph (`p` if it covers several), `text` = member texts joined by a blank line. `title: true` when the group is exactly the title paragraph. Other paragraphs have id `p<index>` (whole-file paragraph index; it shifts when text is added).
- `etag` = quoted sha1 base64url of `mdText + "\0" + versionsText` (versions text is empty if no file). The ETag header is the same.
- `history` is oldest first.

**GET /api/history/:slug/:file**: `file` must match `<YYYYMMDD-HHMMSS-mmm>.md`, else 400. Missing is 404. Returns `{ title, blocks: [{ id: "p<i>", kind, text }] }`. With `?raw=1` it returns the Markdown (`text/markdown; charset=utf-8`). Snapshot ids are not stable: diff by paragraph text.

**POST /api/ui/:slug**: body is the full ui.json object. 404 if the .md is missing. Written by temp file plus rename. Returns `{ ok: true }`. No snapshot, no etag change.

**POST /api/accept/:slug**: body `{ "group": "g1", "pick": 2, "etag": "<etag of the last GET>" }`. `pick` is 1-based (0 is invalid). All inside the per-piece lock, files written by temp file plus rename.
- Title group (exactly the title paragraph): rewrites the `# ` line with the option as a plain title, renames the .md and its folder to the new slug (`-2`, `-3` on a clash), removes the group, logs `Title: <new>`. Returns `{ slug, title }`.
- Other group: replaces the group's paragraphs (first start to last end) with the option text, removes the group, logs `Picked version <pick> of <group>: <note>`. Returns `{ slug }` (unchanged).
- 400: bad JSON, missing fields, `pick` out of range, empty title after cleaning. 404: no piece, group missing or stale. 409 `{ "error": "changed" }`: etag differs or the file changed during the write. The page then reloads.
- The group is removed from versions.json. ui.json is not touched; the page drops picks, compare and feedback for it.

Slugs not matching `[a-z0-9-]+` give 400. Path traversal is impossible.

## Paragraph rules (`parseParas`)

- Offsets are in the original text. A leading BOM is skipped. CR is removed from lines.
- Front matter (`---` first line, closing `---`) is skipped. Unclosed means ordinary text.
- A blank (whitespace only) line ends a paragraph.
- A line starting `#`, `##` or `###` plus a space or tab is its own paragraph (h1 to h3). `####` is plain text. No setext headings.
- A fence line (` ``` ` or `~~~`, up to 3 spaces indent) opens a `code` paragraph. It closes on a line of the same character, at least as long, then only spaces. Blank lines inside stay. An unclosed fence runs to the end of the file.
- Everything else (lists, quotes, tables, HTML) is plain text. A tight list is one paragraph.
- A group's `original` is parsed the same way. Its paragraphs must be a run of consecutive paragraphs in the .md. Matching: exact on `raw` (or on `text`, so a heading original may omit `#`), then again with whitespace collapsed. Document order, first free run wins, a paragraph is claimed by one group only.

## Snapshot rules

- A snapshot is an exact copy of the .md text, named `YYYYMMDD-HHMMSS-mmm.md` (UTC).
- Made when a good read shows .md text different from the cached text. First read in a server run: only if there is no snapshot or the newest differs. Never for versions.json or ui.json changes. Never for empty or whitespace-only text (the last good doc is kept).
- Changes are found by stat (mtime, size, inode) on each request and a 1 s interval. No fs.watch.
- Note for a snapshot: the last log entry whose time is after the previous snapshot time plus 15 s and at or before this snapshot time plus 15 s (no lower bound for the first). Else empty.
