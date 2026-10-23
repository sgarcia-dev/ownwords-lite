import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let home, pub, child, base;

const doc = (title, note) => JSON.stringify({
  title, blocks: [{ id: 'b1', kind: 'p', text: 'Hello there.' }],
  log: note ? [{ at: '2026-10-23T10:00:00Z', note }] : [],
});
const writeDoc = (slug, text) => fs.writeFile(path.join(home, slug, 'doc.json'), text);
const get = (p, headers = {}) => fetch(base + p, { headers });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// fetch() would tidy "..", so send traversal paths raw.
const raw = (p) => new Promise((resolve, reject) => {
  const { port } = new URL(base);
  http.get({ host: '127.0.0.1', port, path: p }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
});

before(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'ow-lite-'));
  pub = path.join(home, 'public-probe');
  await fs.mkdir(pub);
  await fs.mkdir(path.join(home, 'alpha'));
  await fs.mkdir(path.join(home, 'beta'));
  await writeDoc('alpha', doc('Alpha', 'first draft'));
  await sleep(20);
  await writeDoc('beta', doc('Beta'));
  child = spawn(process.execPath, ['server.js'], { cwd: root, env: { ...process.env, OWNWORDS_LITE_HOME: home, OWNWORDS_LITE_PUBLIC: pub, PORT: '0' } });
  base = await new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (d) => { out += d; const m = out.match(/http:\/\/127\.0\.0\.1:\d+/); if (m) resolve(m[0]); });
    child.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
});

after(async () => {
  child?.kill();
  await fs.rm(home, { recursive: true, force: true });
});

test('lists pieces newest first', async () => {
  const list = await (await get('/api/pieces')).json();
  assert.deepEqual(list.map((p) => [p.slug, p.title]), [['beta', 'Beta'], ['alpha', 'Alpha']]);
  assert.ok(list[0].updated);
});

test('get doc has etag, history, and answers 304', async () => {
  const res = await get('/api/doc/alpha');
  assert.equal(res.status, 200);
  const etag = res.headers.get('etag');
  const body = await res.json();
  assert.equal(body.etag, etag);
  assert.equal(body.doc.title, 'Alpha');
  assert.deepEqual(body.ui, { selection: null, picks: {} });
  assert.equal(body.history.length, 1);
  assert.equal(body.history[0].note, 'first draft');
  const again = await get('/api/doc/alpha', { 'if-none-match': etag });
  assert.equal(again.status, 304);
  const snap = await (await get(`/api/history/alpha/${body.history[0].file}`)).json();
  assert.equal(snap.title, 'Alpha');
});

test('half-written doc serves last good, then recovers with a snapshot and note', async () => {
  const before = await (await get('/api/doc/alpha')).json();
  await writeDoc('alpha', '{"title": "Alp');
  const during = await get('/api/doc/alpha');
  assert.equal(during.status, 200);
  const d = await during.json();
  assert.equal(d.etag, before.etag);
  assert.equal(d.doc.title, 'Alpha');
  assert.equal(d.history.length, before.history.length);

  await writeDoc('alpha', doc('Alpha two', 'tightened intro'));
  const after = await (await get('/api/doc/alpha')).json();
  assert.notEqual(after.etag, before.etag);
  assert.equal(after.doc.title, 'Alpha two');
  assert.equal(after.history.length, before.history.length + 1);
  assert.equal(after.history.at(-1).note, 'tightened intro');
  const files = await fs.readdir(path.join(home, 'alpha', 'history'));
  assert.equal(files.length, after.history.length);
  assert.match(files[0], /^\d{8}-\d{6}-\d{3}\.json$/);
});

test('ui POST keeps etag and snapshots, and shows up in GET', async () => {
  const before = await (await get('/api/doc/beta')).json();
  const ui = { selection: { scope: 'all', blocks: ['b1'], text: 'Hello', showing: {}, at: '2026-10-23T10:00:00Z' }, picks: { b1: 1 } };
  const res = await fetch(base + '/api/ui/beta', { method: 'POST', body: JSON.stringify(ui) });
  assert.deepEqual(await res.json(), { ok: true });
  await sleep(1200); // let the 1 s interval run too
  const after = await (await get('/api/doc/beta')).json();
  assert.equal(after.etag, before.etag);
  assert.equal(after.history.length, before.history.length);
  assert.deepEqual(after.ui, ui);
  assert.equal((await fs.readdir(path.join(home, 'beta', 'history'))).length, 1);
  assert.equal((await fs.readdir(path.join(home, 'beta'))).filter((f) => f.endsWith('.tmp')).length, 0);
  assert.equal((await get('/api/doc/beta', { 'if-none-match': before.etag })).status, 304);
});

test('bad slugs get 400', async () => {
  assert.equal((await get('/api/doc/Bad_Slug')).status, 400);
  assert.equal((await get('/api/doc/a.b')).status, 400);
  assert.equal((await fetch(base + '/api/ui/UP', { method: 'POST', body: '{}' })).status, 400);
  assert.equal((await get('/api/history/bad slug/x.json')).status, 400);
  assert.equal((await get('/api/doc/..%2f..%2fetc')).status, 400);
});

test('path traversal is blocked', async () => {
  await fs.writeFile(path.join(home, 'secret.txt'), 'secret'); // sits next to public-probe
  for (const p of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/..%2f..%2fetc%2fpasswd']) {
    const status = await raw(p);
    assert.ok([400, 403, 404].includes(status), `${p} gave ${status}`);
  }
  assert.equal(await raw('/api/history/alpha/..%2fdoc.json'), 400);
  assert.equal(await raw('/api/history/alpha/..%2f..%2fbeta%2fdoc.json'), 400);
});

test('static files get the right content type', async () => {
  for (const [name, type] of [['index.html', 'text/html'], ['a.css', 'text/css'], ['a.js', 'text/javascript'], ['a.json', 'application/json'], ['a.svg', 'image/svg+xml']]) {
    await fs.writeFile(path.join(pub, name), 'x');
    const res = await get(name === 'index.html' ? '/' : '/' + name);
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('content-type').startsWith(type), name);
  }
  assert.equal((await get('/nope.txt')).status, 404);
});

test('port in use prints a message and exits 1', async () => {
  const port = new URL(base).port;
  const second = spawn(process.execPath, ['server.js'], { cwd: root, env: { ...process.env, OWNWORDS_LITE_HOME: home, PORT: port } });
  let err = '';
  second.stderr.on('data', (d) => { err += d; });
  const code = await new Promise((r) => second.on('exit', r));
  assert.equal(code, 1);
  assert.match(err, /already in use/);
});
