// Ownwords Lite server. Node, no dependencies. See CONTRACT.md.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HOME = path.resolve(process.env.OWNWORDS_LITE_HOME || path.join(os.homedir(), 'Documents', 'ownwords-lite'));
const PORT = Number(process.env.PORT ?? 4646);
const PUBLIC = path.resolve(process.env.OWNWORDS_LITE_PUBLIC || path.join(path.dirname(fileURLToPath(import.meta.url)), 'public'));
const SLUG = /^[a-z0-9-]+$/;
const SNAP = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)-(\d{3})\.json$/;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const good = new Map(); // slug -> { key, text, etag, doc, history: [{ file, at, note }] }

const lastNote = (doc) => (Array.isArray(doc?.log) && doc.log.at(-1)?.note) || '';
const snapAt = (file) => { const m = SNAP.exec(file); return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.${m[7]}Z`; };
const snapName = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').replace('.', '-').replace('Z', '') + '.json';
const sha = (text) => `"${crypto.createHash('sha1').update(text).digest('base64url')}"`;

async function readHistory(dir) {
  const files = (await fs.readdir(dir).catch(() => [])).filter((f) => SNAP.test(f)).sort();
  const out = [];
  for (const file of files) {
    let note = '';
    try { note = lastNote(JSON.parse(await fs.readFile(path.join(dir, file), 'utf8'))); } catch {}
    out.push({ file, at: snapAt(file), note });
  }
  return out;
}

// Re-read doc.json only when its stat changed. Keep the last good parse on any trouble.
async function doRefresh(slug) {
  const dir = path.join(HOME, slug);
  const file = path.join(dir, 'doc.json');
  const stat = async () => { const s = await fs.stat(file); return `${s.mtimeMs}:${s.size}:${s.ino}`; };
  const prev = good.get(slug);
  let key;
  try { key = await stat(); } catch { return prev ?? null; }
  if (prev?.key === key) return prev;
  const text = await fs.readFile(file, 'utf8').catch(() => null);
  if (text === null || (await stat().catch(() => null)) !== key) return prev ?? null; // changed mid-read
  let doc;
  try { doc = JSON.parse(text); } catch { return prev ?? null; } // half-written
  if (!doc || typeof doc !== 'object') return prev ?? null;
  if (prev && prev.text === text) { prev.key = key; return prev; } // touched, not changed
  const history = prev?.history ?? await readHistory(path.join(dir, 'history'));
  const entry = { key, text, etag: sha(text), doc, history };
  good.set(slug, entry);
  const latest = history.at(-1);
  const same = latest && !prev && (await fs.readFile(path.join(dir, 'history', latest.file), 'utf8').catch(() => null)) === text;
  if (!same) {
    const name = snapName();
    await fs.mkdir(path.join(dir, 'history'), { recursive: true });
    await fs.writeFile(path.join(dir, 'history', name), text);
    history.push({ file: name, at: snapAt(name), note: lastNote(doc) });
  }
  return entry;
}

const queue = new Map(); // one refresh at a time per piece, so a change makes one snapshot
const refresh = (slug) => {
  const run = (queue.get(slug) ?? Promise.resolve()).then(() => doRefresh(slug));
  queue.set(slug, run.catch(() => {}));
  return run;
};

async function slugs() {
  const items = await fs.readdir(HOME, { withFileTypes: true }).catch(() => []);
  return items.filter((d) => d.isDirectory() && SLUG.test(d.name)).map((d) => d.name);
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

async function api(req, res, parts) {
  const [, kind, slug, file] = parts; // ['', 'doc', slug, file]
  if (kind === 'pieces' && req.method === 'GET') {
    const list = [];
    for (const s of await slugs()) {
      const e = await refresh(s);
      if (!e) continue;
      const updated = (await fs.stat(path.join(HOME, s, 'doc.json'))).mtime.toISOString();
      list.push({ slug: s, title: e.doc.title ?? s, updated });
    }
    return send(res, 200, list.sort((a, b) => b.updated.localeCompare(a.updated)));
  }
  if (!['doc', 'history', 'ui'].includes(kind)) return send(res, 404, { error: 'not found' });
  if (!slug || !SLUG.test(slug)) return send(res, 400, { error: 'bad slug' });
  if (kind === 'doc' && req.method === 'GET') {
    const e = await refresh(slug);
    if (!e) return send(res, 404, { error: 'no such piece' });
    if (req.headers['if-none-match'] === e.etag) return send(res, 304, undefined, { etag: e.etag });
    const ui = await fs.readFile(path.join(HOME, slug, 'ui.json'), 'utf8').then(JSON.parse).catch(() => ({ selection: null, picks: {} }));
    return send(res, 200, { doc: e.doc, ui, etag: e.etag, history: e.history }, { etag: e.etag });
  }
  if (kind === 'history' && req.method === 'GET') {
    if (!file || !SNAP.test(file)) return send(res, 400, { error: 'bad file' });
    const text = await fs.readFile(path.join(HOME, slug, 'history', file), 'utf8').catch(() => null);
    return text === null ? send(res, 404, { error: 'not found' }) : send(res, 200, text, { 'content-type': TYPES['.json'] });
  }
  if (kind === 'ui' && req.method === 'POST') {
    if (!(await fs.stat(path.join(HOME, slug)).catch(() => null))?.isDirectory()) return send(res, 404, { error: 'no such piece' });
    let ui;
    try { ui = JSON.parse(await readBody(req)); } catch (e) { if (e.status) throw e; return send(res, 400, { error: 'bad json' }); }
    if (!ui || typeof ui !== 'object' || Array.isArray(ui)) return send(res, 400, { error: 'ui must be an object' });
    const target = path.join(HOME, slug, 'ui.json');
    const tmp = `${target}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(ui, null, 2));
    await fs.rename(tmp, target);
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
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname.startsWith('/api/')) return await api(req, res, pathname.slice(4).split('/'));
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

await fs.mkdir(HOME, { recursive: true });
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Ownwords Lite: http://127.0.0.1:${server.address().port}`);
  setInterval(() => slugs().then((l) => Promise.all(l.map(refresh))).catch(() => {}), 1000);
});
