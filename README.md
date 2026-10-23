# Ownwords Lite

Ownwords Lite is a tiny local page for polishing your writing with an AI agent. The page shows your text and lets you select a sentence, paragraph or section. You tell the agent in chat what to change, and the page shows the new version, a before and after view, and a timeline. It has no dependencies, no MCP server and no prompt box.

## Run

```
node server.js
```

Needs Node 26. It serves `http://127.0.0.1:4646`. Set `PORT` to change the port and `OWNWORDS_LITE_HOME` to change where pieces are stored (default `~/Documents/ownwords-lite`). Tests: `node --test`.

## Use with Claude Code or Codex

The agent does the editing. Give it the skill:

1. Copy `skill/SKILL.md` into your agent's skills folder: `~/.claude/skills/polish/SKILL.md` for Claude Code, `~/.agents/skills/polish/SKILL.md` for Codex.
2. In the skill file, change the two `/Users/sgarcia/src/ownwords-lite` paths to where you cloned this repo.
3. Tell the agent "start polishing" and paste your text.

The agent writes your text to `<slug>/doc.json`, starts the server if needed, and opens the page. Select text on the page, then tell the agent in chat what you want ("give me 3 versions of this sentence", "shorter", "take 2"). The page updates by itself.

## Files

Each piece lives in `~/Documents/ownwords-lite/<slug>/`:

- `doc.json`: title, blocks (with optional versions) and a change log. The agent writes it.
- `ui.json`: what you selected and which version each block shows. Only the page writes it.
- `history/`: a snapshot each time `doc.json` changes. The server writes it.

Exact formats are in [CONTRACT.md](CONTRACT.md). A sample piece is in `examples/sample/doc.json`. To try it, copy the `sample` folder into `~/Documents/ownwords-lite/` and open `http://127.0.0.1:4646/#sample`.

## Share with a friend

Send them this folder or the repo link. They need Node 26 and an agent that reads skills. They run `node server.js`, install the skill, and say "start polishing". Nothing leaves their machine.
