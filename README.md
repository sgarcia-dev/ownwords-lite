# Ownwords Lite

Ownwords Lite is a tiny local page for polishing your writing with an AI agent. Your writing stays in plain Markdown files in a folder you choose. The page shows the text; you select parts, mark what you like and dislike, flip through versions in place and compare them. You tell the agent in chat what to change. No dependencies, no MCP server, no prompt box.

## Run

```
node server.js [folder]
```

Needs Node 26. It serves `http://127.0.0.1:4646`. Pieces live in `folder`, else `OWNWORDS_DIR`, else `~/Desktop/Ownwords`. Set `PORT` to change the port. Tests: `node --test`.

## Use with Claude Code or Codex

The agent does the editing. Give it the skill:

1. Copy `skill/SKILL.md` into your agent's skills folder: `~/.claude/skills/polish/SKILL.md` for Claude Code, `~/.agents/skills/polish/SKILL.md` for Codex.
2. In the skill file, change the `/Users/sgarcia/src/ownwords-lite` paths to where you cloned this repo.
3. Tell the agent "start polishing" and paste your text.

On the page: click a sentence to select it (the bar widens it to a paragraph, section or everything). 👍 and 👎 mark what you like or dislike; click again for "really", a third time to clear, and add an optional note. Arrows flip between versions; "Compare" shows the changes against any other version. The timeline lists every saved change and compares the whole piece against any of them. Then tell the agent "make 3 more", "take 3" or "shorter".

## Files

```
<folder>/<name>.md                      your piece: any Markdown file you drop here; the first "# " line is the title
<folder>/.ownwords/<name>/versions.json pending versions and the change log (the agent writes it)
<folder>/.ownwords/<name>/closed.json   groups you accepted or dropped (the server writes it)
<folder>/.ownwords/<name>/ui.json       selection, picks, compare and marks (the page writes it)
<folder>/.ownwords/<name>/history/*.md  a snapshot after each change (the server writes it)
```

Delete `.ownwords/` and you lose only pending versions, marks and history; your text is untouched. "Use this title" renames the file. Exact formats: [CONTRACT.md](CONTRACT.md). A sample is in `examples/`: run `node server.js examples` and open `http://127.0.0.1:4646/#sample`.

Moving from the first version (`~/Documents/ownwords-lite/<slug>/doc.json`): `node migrate.js ~/Documents/ownwords-lite "$HOME/Desktop/Ownwords"`. It never changes the old folder.

## Share with a friend

Send them this folder or the repo link. They need Node 26 and an agent that reads skills. They run `node server.js`, install the skill, and say "start polishing". Nothing leaves their machine.
