#!/usr/bin/env node
// One-off: convert the old layout (<oldHome>/<slug>/doc.json) to Markdown files.
// Usage: node migrate.js <oldHome> <newDir>. Never writes to oldHome.
import fs from 'node:fs/promises';
import path from 'node:path';
import { buildDoc, cleanVersions, SNAP } from './lib/md.js';

const [oldHome, newDirArg] = process.argv.slice(2);
if (!oldHome || !newDirArg) {
  console.error('Usage: node migrate.js <oldHome> <newDir>');
  process.exit(2);
}
const newDir = path.resolve(newDirArg);
const SLUG = /^[a-z0-9-]+$/;
const MARK = { h1: '# ', h2: '## ', h3: '### ' };
let failed = false;
const warn = (m) => console.error('warning: ' + m);
const skip = (slug, why) => { console.log(`skip ${slug}: ${why}`); failed = true; };

const exists = (p) => fs.access(p).then(() => true, () => false);
const readJson = async (p) => JSON.parse(await fs.readFile(p, 'utf8'));

async function writeAtomic(file, text) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  await fs.writeFile(tmp, text);
  await fs.rename(tmp, file);
}

// One block to Markdown text, or '' for an empty block.
function blockMd(b) {
  if (!b || typeof b.text !== 'string' || !b.text.trim()) return '';
  return (MARK[b.kind] || '') + b.text;
}

function toMd(doc, slug, warnings = true) {
  const blocks = Array.isArray(doc && doc.blocks) ? doc.blocks : [];
  const parts = [];
  if (!blocks.some((b) => b && b.kind === 'h1' && blockMd(b)) && typeof doc.title === 'string' && doc.title.trim()) {
    parts.push('# ' + doc.title);
  }
  for (const b of blocks) {
    const md = blockMd(b);
    if (!md) continue;
    if (warnings && (!b.kind || b.kind === 'p') && /^(#|```|~~~)/.test(md)) {
      warn(`${slug}: paragraph block ${b.id} starts with # or a fence, it will read as ${md[0] === '#' ? 'a heading' : 'code'}`);
    }
    parts.push(md);
  }
  return parts.length ? parts.join('\n\n') + '\n' : '';
}

async function migrate(slug) {
  const from = path.join(oldHome, slug);
  let doc;
  try {
    doc = await readJson(path.join(from, 'doc.json'));
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('not an object');
  } catch {
    return skip(slug, 'doc.json unreadable');
  }
  const mdFile = path.join(newDir, slug + '.md');
  const side = path.join(newDir, '.ownwords', slug);
  if ((await exists(mdFile)) || (await exists(side))) return skip(slug, 'exists');

  const md = toMd(doc, slug);
  const blocks = Array.isArray(doc.blocks) ? doc.blocks : [];

  // Groups: blocks with options, in block order.
  const groups = [];
  const groupOf = new Map(); // old block id -> group
  for (const b of blocks) {
    if (!b || !Array.isArray(b.options) || !b.options.length) continue;
    const original = blockMd(b);
    if (!original) continue;
    const g = {
      id: 'g' + (groups.length + 1),
      original,
      options: b.options
        .filter((o) => o && typeof o.text === 'string')
        .map((o) => ({ text: o.text, note: typeof o.note === 'string' ? o.note : '' })),
    };
    groups.push(g);
    groupOf.set(b.id, g);
  }
  const versions = cleanVersions({ groups, log: doc.log });
  const versionsOut = { groups: versions.groups, log: versions.log };

  // ui.json
  const ui = { selection: null, picks: {} };
  let oldUi = null;
  try { oldUi = await readJson(path.join(from, 'ui.json')); } catch { /* none */ }
  if (oldUi && typeof oldUi === 'object') {
    if (oldUi.selection != null) warn(`${slug}: selection dropped`);
    const picks = oldUi.picks && typeof oldUi.picks === 'object' ? oldUi.picks : {};
    for (const [bid, v] of Object.entries(picks)) {
      const g = groupOf.get(bid);
      if (g && Number.isInteger(v) && v >= 0 && v <= g.options.length) ui.picks[g.id] = v;
      else warn(`${slug}: pick for ${bid} dropped`);
    }
  }

  // History
  const snaps = [];
  let names = [];
  try { names = (await fs.readdir(path.join(from, 'history'))).sort(); } catch { /* none */ }
  for (const f of names) {
    if (!f.endsWith('.json')) continue;
    const mdName = f.slice(0, -5) + '.md';
    if (!SNAP.test(mdName)) continue;
    try {
      const old = await readJson(path.join(from, 'history', f));
      if (!old || typeof old !== 'object' || !Array.isArray(old.blocks)) throw new Error('bad');
      const text = toMd(old, slug, false);
      if (!text.trim()) throw new Error('empty');
      snaps.push([mdName, text]);
    } catch {
      warn(`${slug}: snapshot ${f} skipped (unreadable)`);
    }
  }

  // Self-check before anything is written.
  const check = buildDoc(md, versionsOut, slug);
  if (check.stale.length) {
    console.log(`fail ${slug}: ${check.stale.length} group(s) would be stale: ${check.stale.map((g) => g.id).join(', ')}`);
    failed = true;
    return;
  }

  // Write order: history, versions.json, ui.json, then the .md.
  await fs.mkdir(newDir, { recursive: true });
  for (const [name, text] of snaps) await writeAtomic(path.join(side, 'history', name), text);
  await writeAtomic(path.join(side, 'versions.json'), JSON.stringify(versionsOut, null, 2) + '\n');
  await writeAtomic(path.join(side, 'ui.json'), JSON.stringify(ui, null, 2) + '\n');
  await writeAtomic(mdFile, md);

  // Read back.
  const back = buildDoc(await fs.readFile(mdFile, 'utf8'), await readJson(path.join(side, 'versions.json')), slug);
  if (back.stale.length) {
    console.log(`fail ${slug}: group stale after write`);
    failed = true;
    return;
  }
  console.log(`${slug}: ${back.blocks.length} blocks, ${groups.length} groups, ${snaps.length} snapshots`);
}

let entries;
try {
  entries = await fs.readdir(oldHome, { withFileTypes: true });
} catch (e) {
  console.error(`Cannot read ${oldHome}: ${e.code || e.message}`);
  process.exit(2);
}
for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
  if (!e.isDirectory() || !SLUG.test(e.name)) continue;
  if (!(await exists(path.join(oldHome, e.name, 'doc.json')))) continue;
  try { await migrate(e.name); } catch (err) { console.log(`fail ${e.name}: ${err.message}`); failed = true; }
}
process.exit(failed ? 1 : 0);
