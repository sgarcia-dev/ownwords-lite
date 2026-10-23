# Ownwords Lite contract

Full design: /Users/sgarcia/agents/specs/ownwords/tasks/2026-10-23--mvp-reset/mvp-reset.md (section "Design").

Zero npm dependencies. Node 26. Plain browser scripts, no build, no CDN.

## Files
- server.js            (worker 08)  + test/server.test.js (node:test)
- public/index.html    (worker 09)  loads, in order: style.css, diff.css, diff.js, timeline.js, app.js
- public/style.css, public/app.js   (worker 09)
- public/diff.js, public/timeline.js, public/diff.css (worker 10)
- README.md, examples/sample/doc.json, skill files (worker 11)

## Browser globals (all under window.OW)
- OW.diffWords(a, b) -> [{ type: 'same'|'add'|'del', text }]  word+space tokens, LCS, per block.
- OW.renderDiff(oldText, newText) -> HTML string. Escaped text. Deletions in
  <del class="ow-del">, insertions in <ins class="ow-ins">. Blank lines in text
  ("\n\n") become paragraph breaks (</p><p>), single "\n" becomes <br>.
  oldText null -> whole new text as insertion; newText null -> whole old text as deletion.
- OW.timeline.init(panelEl, { onBase(file), onShow(file|null) })
- OW.timeline.render(history, { baseFile, showFile })
  history = [{ file, at, note }] oldest first; render newest first.
  Each row: time, note (or "Edited" if none), buttons "Compare" (onBase) and "View" (onShow).
  The current (latest) row is marked "now". A "Back to live" button calls onShow(null) when showFile is set.

## HTTP API (server.js, 127.0.0.1:4646, env PORT and OWNWORDS_LITE_HOME, default ~/Documents/ownwords-lite)
- GET /                       -> public/index.html; other static files from public/
- GET /api/pieces             -> [{ slug, title, updated }] newest first
- GET /api/doc/:slug          -> { doc, ui, etag, history: [{ file, at, note }] }  ETag header; 304 on If-None-Match match.
                                 If doc.json fails to parse, serve the last good parse.
- GET /api/history/:slug/:file -> snapshot doc JSON
- POST /api/ui/:slug          body = full ui.json object; written atomically (temp + rename). Returns { ok: true }.
                                 Writing ui.json must NOT change the doc etag or create a snapshot.
- Snapshots: whenever doc.json content changes and parses, write history/<YYYYMMDD-HHMMSS-mmm>.json.
  note = last entry of doc.log at that moment (or "").  First good read creates the first snapshot.
  Detect changes by stat (mtime+size) on each request and a 1 s interval; no fs.watch.
- Slugs: [a-z0-9-]+ only; anything else 400. Path traversal impossible.

## doc.json
{ "title": str, "blocks": [ { "id": "b1", "kind": "h1"|"h2"|"h3"|"p", "text": str,
  "options"?: [ { "text": str, "note"?: str } ] } ], "log": [ { "at": iso, "note": str } ] }
Version 0 is text; options are versions 1..n.

## ui.json (written only by the page)
{ "selection": null | { "scope": "sentence"|"paragraph"|"section"|"all"|"free",
  "blocks": ["b2"], "text": "exact selected text", "showing": { "b2": 1 }, "at": iso },
  "picks": { "b2": 1 } }
