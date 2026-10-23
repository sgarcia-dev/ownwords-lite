import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let dir, pub, child, base;

const mdPath = (slug) => path.join(dir, slug + '.md');
const side = (slug, ...p) => path.join(dir, '.ownwords', slug, ...p);
const put = (slug, text) => fs.writeFile(mdPath(slug), text);
const putV = async (slug, v) => {
  await fs.mkdir(side(slug), { recursive: true });
  await fs.writeFile(side(slug, 'versions.json'), typeof v === 'string' ? v : JSON.stringify(v));
};
const readV = async (slug) => JSON.parse(await fs.readFile(side(slug, 'versions.json'), 'utf8'));
const exists = (f) => fs.stat(f).then(() => true, () => false);
const get = (p, headers = {}) => fetch(base + p, { headers });
const getDoc = async (slug) => (await get('/api/doc/' + slug)).json();
const post = (p, body) => fetch(base + p, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// fetch() would tidy "..", so send traversal paths raw.
const raw = (p) => new Promise((resolve, reject) => {
  const { port } = new URL(base);
  http.get({ host: '127.0.0.1', port, path: p }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
});

const start = (args, env) => new Promise((resolve, reject) => {
  const proc = spawn(process.execPath, ['server.js', ...args], { cwd: root, env: { ...process.env, OWNWORDS_LITE_PUBLIC: pub, PORT: '0', ...env } });
  let out = '';
  proc.stdout.on('data', (d) => { out += d; const m = out.match(/http:\/\/127\.0\.0\.1:\d+/); if (m) resolve({ proc, url: m[0] }); });
  proc.on('exit', (c) => reject(new Error(`server exited ${c}`)));
});

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ow-lite-'));
  pub = path.join(dir, 'public-probe');
  await fs.mkdir(pub);
  await put('alpha', '# Alpha\n\nHello.\n');
  await sleep(20);
  await put('beta', 'No heading here.\n');
  await put('Bad Name', '# Nope\n');
  await put('CAPS', '# Nope\n');
  await fs.writeFile(path.join(dir, 'notes.txt'), 'nope');
  ({ proc: child, url: base } = await start([dir]));
});

after(async () => {
  child?.kill();
  await fs.rm(dir, { recursive: true, force: true });
});

test('lists pieces newest first, title from first h1, ignores non-slug and non-md files', async () => {
  const list = await (await get('/api/pieces')).json();
  assert.ok(Array.isArray(list));
  assert.deepEqual(list.map((p) => [p.slug, p.title]), [['beta', 'beta'], ['alpha', 'Alpha']]);
  assert.ok(!Number.isNaN(Date.parse(list[0].updated)));
});

test('get doc: exact fields, etag header equals body, 304, dir', async () => {
  const res = await get('/api/doc/alpha');
  assert.equal(res.status, 200);
  const etag = res.headers.get('etag');
  const body = await res.json();
  assert.deepEqual(Object.keys(body).sort(), ['dir', 'doc', 'etag', 'history', 'ui']);
  assert.deepEqual(Object.keys(body.doc).sort(), ['blocks', 'log', 'stale', 'title']);
  assert.equal(body.etag, etag);
  assert.equal(body.dir, dir);
  assert.equal(body.doc.title, 'Alpha');
  assert.deepEqual(body.doc.blocks, [{ id: 'p0', kind: 'h1', text: 'Alpha' }, { id: 'p1', kind: 'p', text: 'Hello.' }]);
  assert.deepEqual(body.ui, { selection: null, picks: {} });
  assert.equal(body.history.length, 1);
  assert.equal((await get('/api/doc/alpha', { 'if-none-match': etag })).status, 304);
  assert.equal((await get('/api/doc/nothere')).status, 404);
});

test('groups: option block, multi-paragraph group, stale group listed in doc.stale', async () => {
  await put('groups', '# Groups\n\nOne.\n\nTwo.\n\nThree.\n\nTail.\n');
  await putV('groups', {
    groups: [
      { id: 'g1', original: 'One.\n\nTwo.\n\nThree.', options: [{ text: 'A.\n\nB.', note: 'short' }] },
      { id: 'g2', original: 'Gone paragraph.', options: [{ text: 'x', note: 'n' }] },
      { id: 'g3', original: 'Tail.', options: [{ text: 'End.' }] },
    ],
    log: [],
  });
  const { doc } = await getDoc('groups');
  assert.deepEqual(doc.blocks, [
    { id: 'p0', kind: 'h1', text: 'Groups' },
    { id: 'g1', kind: 'p', text: 'One.\n\nTwo.\n\nThree.', options: [{ text: 'A.\n\nB.', note: 'short' }] },
    { id: 'g3', kind: 'p', text: 'Tail.', options: [{ text: 'End.', note: '' }] },
  ]);
  assert.deepEqual(doc.stale, [{ id: 'g2', original: 'Gone paragraph.', options: [{ text: 'x', note: 'n' }] }]);
});

test('edit changes etag, makes one .md snapshot with the log note; history get returns blocks and ?raw=1 Markdown', async () => {
  await put('edit', '# Edit\n\nFirst.\n');
  await putV('edit', { groups: [], log: [{ at: '2000-01-01T00:00:00Z', note: 'first' }] });
  const one = await getDoc('edit');
  assert.equal(one.history.length, 1);
  assert.equal(one.history[0].note, 'first');
  assert.match(one.history[0].file, /^\d{8}-\d{6}-\d{3}\.md$/);
  await sleep(600);
  // The log entry for the next snapshot sits inside its window: after the first snapshot + 15 s.
  const at = new Date(Date.parse(one.history[0].at) + 15_500).toISOString();
  await putV('edit', { groups: [], log: [{ at: '2000-01-01T00:00:00Z', note: 'first' }, { at, note: 'second' }] });
  await put('edit', '# Edit\n\nSecond.\n');
  const two = await getDoc('edit');
  assert.notEqual(two.etag, one.etag);
  assert.deepEqual(two.history.map((h) => h.note), ['first', 'second']);
  assert.equal((await fs.readdir(side('edit', 'history'))).length, 2);
  const snap = await (await get(`/api/history/edit/${two.history[0].file}`)).json();
  assert.deepEqual(snap, { title: 'Edit', blocks: [{ id: 'p0', kind: 'h1', text: 'Edit' }, { id: 'p1', kind: 'p', text: 'First.' }] });
  const md = await get(`/api/history/edit/${two.history[0].file}?raw=1`);
  assert.match(md.headers.get('content-type'), /^text\/markdown/);
  assert.equal(await md.text(), '# Edit\n\nFirst.\n');
  assert.equal((await get('/api/history/edit/20200101-000000-000.md')).status, 404);
});

test('empty file keeps last good doc and makes no snapshot', async () => {
  await put('empty', '# Empty\n\nBody.\n');
  const one = await getDoc('empty');
  await put('empty', '');
  const during = await getDoc('empty');
  assert.equal(during.etag, one.etag);
  assert.equal(during.doc.title, 'Empty');
  await put('empty', '  \n\n');
  assert.equal((await getDoc('empty')).etag, one.etag);
  assert.equal((await fs.readdir(side('empty', 'history'))).length, 1);
  await put('empty', '# Empty\n\nBack.\n');
  const back = await getDoc('empty');
  assert.equal(back.history.length, 2);
  assert.notEqual(back.etag, one.etag);
});

test('versions.json change changes etag but makes no snapshot; broken versions.json keeps last good', async () => {
  await put('vers', '# Vers\n\nText.\n');
  await putV('vers', { groups: [{ id: 'g1', original: 'Text.', options: [{ text: 'Other.' }] }], log: [] });
  const one = await getDoc('vers');
  assert.equal(one.doc.blocks[1].id, 'g1');
  await putV('vers', { groups: [{ id: 'g1', original: 'Text.', options: [{ text: 'Other.' }] }], log: [{ at: '2026-10-23T10:00:00Z', note: 'n' }] });
  const two = await getDoc('vers');
  assert.notEqual(two.etag, one.etag);
  assert.equal(two.history.length, 1);
  assert.equal((await fs.readdir(side('vers', 'history'))).length, 1);
  await putV('vers', '{"groups": [');
  const three = await getDoc('vers');
  assert.equal(three.etag, two.etag);
  assert.equal(three.doc.blocks[1].id, 'g1');
});

test('ui POST stores the body as is, keeps etag, no snapshot, no .tmp files; 404 unknown piece; default ui', async () => {
  await put('uipiece', '# Ui\n\nHi.\n');
  const before = await getDoc('uipiece');
  const ui = {
    selection: { scope: 'all', text: 'Hi', at: '2026-10-23T10:00:00Z' }, picks: { g1: 2 },
    compare: { a: 'x', b: 'y' }, feedback: { items: [{ id: 'f1', quote: 'Hi' }] },
  };
  const res = await post('/api/ui/uipiece', ui);
  assert.deepEqual(await res.json(), { ok: true });
  await sleep(1200); // let the 1 s interval run too
  const after = await getDoc('uipiece');
  assert.equal(after.etag, before.etag);
  assert.deepEqual(after.ui, ui);
  assert.equal(after.history.length, 1);
  assert.equal((await fs.readdir(side('uipiece', 'history'))).length, 1);
  for (const d of [dir, side('uipiece')]) assert.equal((await fs.readdir(d)).filter((f) => f.endsWith('.tmp')).length, 0);
  assert.equal((await get('/api/doc/uipiece', { 'if-none-match': before.etag })).status, 304);
  assert.equal((await post('/api/ui/nothere', {})).status, 404);
  assert.equal((await post('/api/ui/uipiece', '[1]')).status, 400);
  assert.equal((await post('/api/ui/uipiece', 'nope')).status, 400);
  await fs.writeFile(side('uipiece', 'ui.json'), '{broken');
  assert.deepEqual((await getDoc('uipiece')).ui, { selection: null, picks: {} });
});

const titlePiece = async (slug, extra = '') => {
  await put(slug, `# Old Name\n\nBody.\n${extra}`);
  await putV(slug, {
    groups: [{ id: 'g1', original: '# Old Name', options: [{ text: '# A Better Title!', note: 'n' }, { text: 'Second  Option', note: '' }] }],
    log: [],
  });
  await fs.writeFile(side(slug, 'ui.json'), JSON.stringify({ selection: null, picks: { g1: 1 } }));
  return getDoc(slug);
};

test('title accept: renames .md and sidecar, rewrites the line, removes group, logs, returns slug', async () => {
  const d = await titlePiece('oldname');
  const res = await post('/api/accept/oldname', { group: 'g1', pick: 1, etag: d.etag });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { slug: 'a-better-title', title: 'A Better Title!' });
  assert.equal(await exists(mdPath('oldname')), false);
  assert.equal(await exists(side('oldname')), false);
  assert.equal(await fs.readFile(mdPath('a-better-title'), 'utf8'), '# A Better Title!\n\nBody.\n');
  assert.ok(await exists(side('a-better-title', 'ui.json')));
  const v = await readV('a-better-title');
  assert.deepEqual(v.groups, []);
  assert.equal(v.log.at(-1).note, 'Title: A Better Title!');
  const nd = await getDoc('a-better-title');
  assert.equal(nd.doc.title, 'A Better Title!');
  assert.deepEqual(nd.doc.stale, []);
  assert.equal(nd.doc.blocks.length, 2);
  assert.equal(nd.doc.log.at(-1).note, 'Title: A Better Title!');
  assert.equal(nd.history.length, 2); // old text plus new text
  assert.equal((await fs.readdir(side('a-better-title', 'history'))).length, 2);
  assert.equal((await get('/api/doc/oldname')).status, 404);
  assert.equal((await fs.readdir(dir)).filter((f) => f.endsWith('.tmp')).length, 0);
});

test('title accept: slug clash gives -2, and pick 2 cleans the text', async () => {
  await put('clash-title', '# Clash Title\n\nx\n');
  const d = await titlePiece('clasher');
  await putV('clasher', { groups: [{ id: 'g1', original: '# Old Name', options: [{ text: '# Clash   Title' }] }], log: [] });
  const d2 = await getDoc('clasher');
  assert.notEqual(d2.etag, d.etag);
  const res = await post('/api/accept/clasher', { group: 'g1', pick: 1, etag: d2.etag });
  assert.deepEqual(await res.json(), { slug: 'clash-title-2', title: 'Clash Title' });
  assert.equal(await fs.readFile(mdPath('clash-title'), 'utf8'), '# Clash Title\n\nx\n');
  assert.equal(await fs.readFile(mdPath('clash-title-2'), 'utf8'), '# Clash Title\n\nBody.\n');
  const e = await titlePiece('plain');
  const r2 = await post('/api/accept/plain', { group: 'g1', pick: 2, etag: e.etag });
  assert.deepEqual(await r2.json(), { slug: 'second-option', title: 'Second Option' });
});

test('paragraph accept: replaces a 3-paragraph group with a 2-paragraph option and logs', async () => {
  await put('para', '# Para\n\nOne.\n\nTwo.\n\nThree.\n\nTail.\n');
  await putV('para', {
    groups: [{ id: 'g1', original: 'One.\n\nTwo.\n\nThree.', options: [{ text: 'First.\n\nSecond.', note: 'tighter' }] }],
    log: [{ at: '2026-10-23T09:00:00Z', note: 'earlier' }],
    extra: 'kept',
  });
  const d = await getDoc('para');
  const res = await post('/api/accept/para', { group: 'g1', pick: 1, etag: d.etag });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { slug: 'para' });
  assert.equal(await fs.readFile(mdPath('para'), 'utf8'), '# Para\n\nFirst.\n\nSecond.\n\nTail.\n');
  const v = await readV('para');
  assert.deepEqual(v.groups, []);
  assert.deepEqual(v.log.map((l) => l.note), ['earlier', 'Picked version 1 of g1: tighter']);
  assert.equal(v.extra, 'kept');
  const nd = await getDoc('para');
  assert.deepEqual(nd.doc.blocks.map((b) => b.text), ['Para', 'First.', 'Second.', 'Tail.']);
  assert.equal(nd.history.length, 2);
  assert.notEqual(nd.etag, d.etag);
});

test('accept errors: stale etag 409, bad pick 400, stale group 404, no piece 404', async () => {
  await put('errs', '# Errs\n\nOne.\n');
  await putV('errs', {
    groups: [
      { id: 'g1', original: 'One.', options: [{ text: 'Uno.' }] },
      { id: 'g2', original: 'Not in the text.', options: [{ text: 'Nope.' }] },
    ],
    log: [],
  });
  const d = await getDoc('errs');
  const ok = { group: 'g1', pick: 1, etag: d.etag };
  const code = async (body) => (await post('/api/accept/errs', body)).status;
  assert.equal(await code({ ...ok, etag: '"old"' }), 409);
  assert.equal(await code({ ...ok, pick: 0 }), 400);
  assert.equal(await code({ ...ok, pick: 2 }), 400);
  assert.equal(await code({ ...ok, pick: 1.5 }), 400);
  assert.equal(await code({ group: 'g1', pick: 1 }), 400);
  assert.equal(await code('nope'), 400);
  assert.equal(await code({ ...ok, group: 'g2' }), 404); // stale group
  assert.equal(await code({ ...ok, group: 'g9' }), 404);
  assert.equal((await post('/api/accept/nothere', ok)).status, 404);
  assert.equal((await post('/api/accept/Bad_Slug', ok)).status, 400);
  assert.equal((await get('/api/accept/errs')).status, 405);
  assert.equal(await fs.readFile(mdPath('errs'), 'utf8'), '# Errs\n\nOne.\n'); // nothing changed
  assert.equal((await readV('errs')).groups.length, 2);
  assert.equal(await code(ok), 200);
});

test('bad slugs 400, traversal blocked', async () => {
  assert.equal((await get('/api/doc/Bad_Slug')).status, 400);
  assert.equal((await get('/api/doc/a.b')).status, 400);
  assert.equal((await post('/api/ui/UP', {})).status, 400);
  assert.equal((await get('/api/history/bad slug/x.md')).status, 400);
  assert.equal((await get('/api/doc/..%2f..%2fetc')).status, 400);
  await fs.writeFile(path.join(dir, 'secret.txt'), 'secret'); // sits next to public-probe
  for (const p of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/..%2f..%2fetc%2fpasswd']) {
    const status = await raw(p);
    assert.ok([400, 403, 404].includes(status), `${p} gave ${status}`);
  }
  assert.equal(await raw('/api/history/alpha/..%2falpha.md'), 400);
  assert.equal(await raw('/api/history/alpha/..%2f..%2fbeta.md'), 400);
  assert.equal(await raw('/api/history/alpha/20200101-000000-000.json'), 400);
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

test('port in use prints a message and exits 1; dir argument beats OWNWORDS_DIR', async () => {
  const port = new URL(base).port;
  const second = spawn(process.execPath, ['server.js', dir], { cwd: root, env: { ...process.env, PORT: port } });
  let err = '';
  second.stderr.on('data', (d) => { err += d; });
  const code = await new Promise((r) => second.on('exit', r));
  assert.equal(code, 1);
  assert.match(err, /already in use/);

  const other = await fs.mkdtemp(path.join(os.tmpdir(), 'ow-lite-other-'));
  const envDir = path.join(other, 'from-env'); // must stay uncreated
  const argDir = path.join(other, 'from-arg');
  await fs.mkdir(argDir);
  await fs.writeFile(path.join(argDir, 'only-here.md'), '# Only Here\n');
  const { proc, url } = await start([argDir], { OWNWORDS_DIR: envDir });
  try {
    const list = await (await fetch(url + '/api/pieces')).json();
    assert.deepEqual(list.map((p) => p.slug), ['only-here']);
    assert.equal((await (await fetch(url + '/api/doc/only-here')).json()).dir, argDir);
    assert.equal(await exists(envDir), false);
  } finally {
    proc.kill();
    await fs.rm(other, { recursive: true, force: true });
  }
});
