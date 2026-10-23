// Ownwords Lite server. Node, no dependencies. See CONTRACT.md.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  parseParas, cleanVersions, matchGroups, buildDoc, slugify, titleFromOption,
  replaceTitle, replaceRange, historyNotes, SNAP, snapAt, snapName,
} from './lib/md.js';

const DIR = path.resolve(process.argv[2] || process.env.OWNWORDS_DIR || path.join(os.homedir(), 'Documents', 'Ownwords Lite'));
const PORT = Number(process.env.PORT ?? 4646);
const PUBLIC = path.resolve(process.env.OWNWORDS_LITE_PUBLIC || path.join(path.dirname(fileURLToPath(import.meta.url)), 'public'));
const SLUG = /^[a-z0-9-]+$/;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.md': 'text/markdown; charset=utf-8',
};
const SIDE = (slug) => path.join(DIR, '.ownwords', slug);
const MD = (slug) => path.join(DIR, slug + '.md');
const VFILE = (slug) => path.join(SIDE(slug), 'versions.json');

// slug -> { key, mdKey, updated, text, vtext, vraw, versions, etag, doc, history: [{ file, at }] }
const good = new Map();

const sha = (text) => `"${crypto.createHash('sha1').update(text).digest('base64url')}"`;
const fail = (status, message) => Object.assign(new Error(message), { status });
const isObject = (x) => x && typeof x === 'object' && !Array.isArray(x);

// One writer at a time per piece, so a change makes one snapshot and an accept never races a refresh.
const queue = new Map();
const withLock = (slug, fn) => {
  const run = (queue.get(slug) ?? Promise.resolve()).then(fn);
  queue.set(slug, run.catch(() => {}));
  return run;
};

async function writeAtomic(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try { await fs.writeFile(tmp, data); await fs.rename(tmp, file); }
  catch (e) { await fs.rm(tmp, { force: true }).catch(() => {}); throw e; }
}

const statKey = async (file) => {
  try { const s = await fs.stat(file); return { key: `${s.mtimeMs}:${s.size}:${s.ino}`, mtime: s.mtime }; }
  catch { return { key: 'none' }; }
};
async function probe(slug) {
  const [md, v] = await Promise.all([statKey(MD(slug)), statKey(VFILE(slug))]);
  return { md, key: `${md.key}|${v.key}` };
}

async function readHistory(slug) {
  const files = (await fs.readdir(path.join(SIDE(slug), 'history')).catch(() => [])).filter((f) => SNAP.test(f)).sort();
  return files.map((file) => ({ file, at: snapAt(file) }));
}

// Re-read the .md and versions.json only when a stat changed. Keep the last good read on any trouble.
async function doRefresh(slug) {
  const prev = good.get(slug);
  const s = await probe(slug);
  if (s.md.key === 'none') { good.delete(slug); return null; }
  if (prev?.key === s.key) return prev;
  const text = await fs.readFile(MD(slug), 'utf8').catch(() => null);
  const vtext = await fs.readFile(VFILE(slug), 'utf8').catch(() => null);
  if (text === null || (await probe(slug)).key !== s.key) return prev ?? null; // changed mid-read
  const blank = !text.trim();
  if (blank && prev?.text.trim()) return prev; // emptied while saving: keep the last good text
  let vraw = prev?.vraw ?? {}, vgood = prev?.vtext ?? '';
  if (vtext === null) { vraw = {}; vgood = ''; }
  else { try { vraw = JSON.parse(vtext); vgood = vtext; } catch {} } // broken JSON: keep the last good
  const versions = cleanVersions(vraw);
  const { titleIndex, ...built } = buildDoc(text, vraw, slug);
  let history = prev?.history ?? await readHistory(slug);
  let snap = false;
  if (!blank) {
    if (prev) snap = text !== prev.text;
    else {
      const last = history.at(-1);
      snap = !last || (await fs.readFile(path.join(SIDE(slug), 'history', last.file), 'utf8').catch(() => null)) !== text;
    }
  }
  if (snap) {
    const file = snapName();
    await fs.mkdir(path.join(SIDE(slug), 'history'), { recursive: true });
    await fs.writeFile(path.join(SIDE(slug), 'history', file), text);
    history = [...history, { file, at: snapAt(file) }];
  }
  const entry = {
    key: s.key, mdKey: s.md.key, updated: s.md.mtime.toISOString(), text, vtext: vgood, vraw, versions,
    etag: sha(text + '\0' + vgood), doc: { ...built, log: versions.log }, history,
  };
  good.set(slug, entry);
  return entry;
}
const refresh = (slug) => withLock(slug, () => doRefresh(slug));

async function slugs() {
  const items = await fs.readdir(DIR, { withFileTypes: true }).catch(() => []);
  return items.filter((d) => d.isFile() && d.name.endsWith('.md') && SLUG.test(d.name.slice(0, -3))).map((d) => d.name.slice(0, -3));
}

const send = (res, status, body, headers = {}) => {
  const json = typeof body !== 'string' && body !== undefined;
  res.writeHead(status, { 'cache-control': 'no-store', ...(json && { 'content-type': TYPES['.json'] }), ...headers });
  res.end(json ? JSON.stringify(body) : body);
};

async function readBody(req, limit = 1_000_000) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw Object.assign(new Error('too large'), { status: 413 }); chunks.push(c); }
  return Buffer.concat(chunks).toString('utf8');
}

async function readObject(req) {
  let body;
  try { body = JSON.parse(await readBody(req)); } catch (e) { throw e.status ? e : fail(400, 'bad json'); }
  if (!isObject(body)) throw fail(400, 'body must be an object');
  return body;
}

// First free slug for a new title, like base, base-2, base-3. Compares lowercase NFC.
async function freeSlug(slug, base) {
  if (base === slug) return slug;
  const key = (n) => n.normalize('NFC').toLowerCase();
  const files = new Set((await fs.readdir(DIR).catch(() => [])).map(key));
  const sides = new Set((await fs.readdir(path.join(DIR, '.ownwords')).catch(() => [])).map(key));
  let s = base;
  for (let n = 2; files.has(s + '.md') || sides.has(s); n++) s = `${base}-${n}`;
  return s;
}

// Write the new text under the new name, then drop the old file. Undo the renames if it fails.
async function swapMd(slug, newSlug, text) {
  const moved = newSlug !== slug && await fs.rename(SIDE(slug), SIDE(newSlug)).then(() => true, (e) => {
    if (e.code !== 'ENOENT') throw e;
    return false;
  });
  try {
    await writeAtomic(MD(newSlug), text);
    if (newSlug !== slug) await fs.unlink(MD(slug));
  } catch {
    if (newSlug !== slug) await fs.rm(MD(newSlug), { force: true }).catch(() => {});
    if (moved) await fs.rename(SIDE(newSlug), SIDE(slug)).catch(() => {});
    throw fail(500, 'could not save the piece');
  }
}

// Use one option. A title group renames the piece. Any other group replaces its paragraphs.
async function accept(req, slug) {
  const b = await readObject(req);
  if (typeof b.group !== 'string' || !Number.isInteger(b.pick) || b.pick < 1 || typeof b.etag !== 'string') {
    throw fail(400, 'need group, pick (1 or more) and etag');
  }
  return withLock(slug, async () => {
    const e = await doRefresh(slug);
    if (!e) throw fail(404, 'no such piece');
    if (e.etag !== b.etag) throw fail(409, 'changed');
    const { paras } = parseParas(e.text);
    const g = e.versions.groups.find((x) => x.id === b.group);
    const f = g && matchGroups(paras, e.versions.groups).found.get(g.id);
    if (!f) throw fail(404, 'no such group');
    const opt = g.options[b.pick - 1];
    if (!opt) throw fail(400, 'pick out of range');
    let newSlug = slug, newText, note, reply = { slug };
    if (f.count === 1 && f.first === paras.findIndex((p) => p.kind === 'h1')) {
      const title = titleFromOption(opt.text);
      if (!title) throw fail(400, 'empty title');
      newText = replaceTitle(e.text, paras[f.first], title);
      newSlug = await freeSlug(slug, slugify(title));
      note = 'Title: ' + title;
      reply = { slug: newSlug, title };
    } else {
      if (!opt.text.trim()) throw fail(400, 'empty option');
      newText = replaceRange(e.text, paras, f.first, f.count, opt.text.trim());
      note = `Picked version ${b.pick} of ${g.id}` + (opt.note ? ': ' + opt.note : '');
    }
    if ((await probe(slug)).key !== e.key) throw fail(409, 'changed'); // an editor or the agent wrote meanwhile
    await swapMd(slug, newSlug, newText);
    const v = isObject(e.vraw) ? e.vraw : {};
    const out = {
      ...v,
      groups: (Array.isArray(v.groups) ? v.groups : []).filter((x) => x?.id !== g.id),
      log: [...(Array.isArray(v.log) ? v.log : []), { at: new Date().toISOString(), note }],
    };
    // On failure there is no rollback: the group just shows as stale.
    await writeAtomic(VFILE(newSlug), JSON.stringify(out, null, 2) + '\n').catch(() => { throw fail(500, 'saved the text but not versions.json'); });
    if (newSlug !== slug) { good.delete(slug); await refresh(newSlug); } else await doRefresh(slug);
    return reply;
  });
}

async function api(req, res, parts, query) {
  const [, kind, slug, file] = parts; // ['', 'doc', slug, file]
  if (kind === 'pieces' && req.method === 'GET') {
    const list = [];
    for (const s of await slugs()) {
      const e = await refresh(s);
      if (e) list.push({ slug: s, title: e.doc.title, updated: e.updated });
    }
    return send(res, 200, list.sort((a, b) => b.updated.localeCompare(a.updated)));
  }
  if (!['doc', 'history', 'ui', 'accept'].includes(kind)) return send(res, 404, { error: 'not found' });
  if (!slug || !SLUG.test(slug)) return send(res, 400, { error: 'bad slug' });
  if (kind === 'doc' && req.method === 'GET') {
    const e = await refresh(slug);
    if (!e) return send(res, 404, { error: 'no such piece' });
    if (req.headers['if-none-match'] === e.etag) return send(res, 304, undefined, { etag: e.etag });
    let ui = await fs.readFile(path.join(SIDE(slug), 'ui.json'), 'utf8').then(JSON.parse).catch(() => null);
    if (!isObject(ui)) ui = { selection: null, picks: {} };
    return send(res, 200, { doc: e.doc, ui, etag: e.etag, history: historyNotes(e.history, e.doc.log), dir: DIR }, { etag: e.etag });
  }
  if (kind === 'history' && req.method === 'GET') {
    if (!file || !SNAP.test(file)) return send(res, 400, { error: 'bad file' });
    const text = await fs.readFile(path.join(SIDE(slug), 'history', file), 'utf8').catch(() => null);
    if (text === null) return send(res, 404, { error: 'not found' });
    if (query.get('raw') === '1') return send(res, 200, text, { 'content-type': TYPES['.md'] });
    const { title, blocks } = buildDoc(text, null, slug);
    return send(res, 200, { title, blocks });
  }
  if ((kind === 'ui' || kind === 'accept') && req.method === 'POST') {
    if (!(await statKey(MD(slug))).mtime) return send(res, 404, { error: 'no such piece' });
    if (kind === 'accept') return send(res, 200, await accept(req, slug));
    await writeAtomic(path.join(SIDE(slug), 'ui.json'), JSON.stringify(await readObject(req), null, 2)); // stored as is
    return send(res, 200, { ok: true });
  }
  send(res, 405, { error: 'method not allowed' });
}

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed');
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return send(res, 400, 'bad path'); }
  if (rel.includes('\0')) return send(res, 400, 'bad path');
  const file = path.resolve(PUBLIC, '.' + (rel.endsWith('/') ? rel + 'index.html' : rel));
  if (file !== PUBLIC && !file.startsWith(PUBLIC + path.sep)) return send(res, 403, 'forbidden');
  const data = await fs.readFile(file).catch(() => null);
  if (data === null) return send(res, 404, 'not found');
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
  res.end(req.method === 'HEAD' ? undefined : data);
}

const server = http.createServer(async (req, res) => {
  try {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    if (pathname.startsWith('/api/')) return await api(req, res, pathname.slice(4).split('/'), searchParams);
    await serveStatic(req, res, pathname);
  } catch (e) {
    if (!res.headersSent) send(res, e.status ?? 500, { error: e.status ? e.message : 'server error' });
    else res.end();
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`Ownwords Lite: port ${PORT} is already in use. Stop the other program or set PORT to a free port.`);
  else console.error(`Ownwords Lite: ${e.message}`);
  process.exit(1);
});

await fs.mkdir(DIR, { recursive: true });
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Ownwords Lite: http://127.0.0.1:${server.address().port}`);
  setInterval(() => slugs().then((l) => Promise.all(l.map(refresh))).catch(() => {}), 1000);
});
