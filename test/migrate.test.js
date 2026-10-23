import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let tmp, oldHome, n = 0;

const w = (p, data) => fs.mkdir(path.dirname(p), { recursive: true })
  .then(() => fs.writeFile(p, typeof data === 'string' ? data : JSON.stringify(data)));
const run = (oldH, newD) => spawnSync(process.execPath, ['migrate.js', oldH, newD], { cwd: root, encoding: 'utf8' });
const fresh = async () => {
  const dir = path.join(tmp, 'case' + ++n);
  await fs.mkdir(dir);
  return { old: path.join(dir, 'old'), out: path.join(dir, 'new') };
};
const read = (p) => fs.readFile(p, 'utf8');
const json = async (p) => JSON.parse(await read(p));

// Snapshot of every file under a folder, for byte comparison.
async function dump(dir) {
  const out = {};
  for (const e of await fs.readdir(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile()) {
      const p = path.join(e.parentPath, e.name);
      out[path.relative(dir, p)] = (await fs.readFile(p)).toString('base64');
    }
  }
  return out;
}

before(async () => { tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ow-migrate-')); });
after(() => fs.rm(tmp, { recursive: true, force: true }));

const P = (id, text, kind = 'p', extra = {}) => ({ id, kind, text, ...extra });

test('converts blocks to Markdown with heading marks and a trailing newline', async () => {
  const { old, out } = await fresh();
  await w(path.join(old, 'alpha', 'doc.json'), {
    title: 'Alpha',
    blocks: [P('b1', 'Alpha', 'h1'), P('b2', 'First.'), P('b3', '   '), P('b4', 'Part', 'h2'), P('b5', 'Sub', 'h3'), P('b6', 'Last.')],
    log: [{ at: '2026-10-23T10:00:00Z', note: 'start' }],
  });
  const r = run(old, out);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(await read(path.join(out, 'alpha.md')), '# Alpha\n\nFirst.\n\n## Part\n\n### Sub\n\nLast.\n');
  assert.match(r.stdout, /^alpha: 5 blocks, 0 groups, 0 snapshots$/m);
  const v = await json(path.join(out, '.ownwords', 'alpha', 'versions.json'));
  assert.deepEqual(v, { groups: [], log: [{ at: '2026-10-23T10:00:00Z', note: 'start' }] });
  assert.deepEqual(await json(path.join(out, '.ownwords', 'alpha', 'ui.json')), { selection: null, picks: {} });

  // No h1 block: the title is prepended. A paragraph starting with # gives a warning.
  const b = await fresh();
  await w(path.join(b.old, 'beta', 'doc.json'), { title: 'Beta', blocks: [P('b1', '# odd start')] });
  const r2 = run(b.old, b.out);
  assert.equal(r2.status, 0);
  assert.equal(await read(path.join(b.out, 'beta.md')), '# Beta\n\n# odd start\n');
  assert.match(r2.stderr, /starts with #/);
});

test('b2-style block: group g1, 3-paragraph options, picks map to g1 with the same value', async () => {
  const { old, out } = await fresh();
  const orig = 'One.\n\nTwo.\n\nThree.\n\nFour.';
  const opts = [1, 2, 3, 4].map((i) => ({ text: `A${i}.\n\nB${i}.\n\nC${i}.`, note: i === 1 ? '' : undefined }));
  await w(path.join(old, 'art', 'doc.json'), {
    title: 'Art',
    blocks: [P('b1', 'Art', 'h1'), P('b2', orig, 'p', { options: opts }), P('b6', 'Tail', 'h2'), P('b7', 'End.')],
    log: [],
  });
  await w(path.join(old, 'art', 'ui.json'), { selection: null, picks: { b2: 3, b7: 1, b1: 1 } });
  const r = run(old, out);
  assert.equal(r.status, 0, r.stderr);
  const md = await read(path.join(out, 'art.md'));
  assert.equal(md, `# Art\n\n${orig}\n\n## Tail\n\nEnd.\n`);
  const v = await json(path.join(out, '.ownwords', 'art', 'versions.json'));
  assert.equal(v.groups.length, 1);
  assert.equal(v.groups[0].id, 'g1');
  assert.equal(v.groups[0].original, orig);
  assert.equal(v.groups[0].options.length, 4);
  assert.equal(v.groups[0].options[0].note, '');
  assert.equal(v.groups[0].options[2].text, 'A3.\n\nB3.\n\nC3.');
  assert.deepEqual((await json(path.join(out, '.ownwords', 'art', 'ui.json'))).picks, { g1: 3 });
  assert.match(r.stdout, /art: 4 blocks, 1 groups, 0 snapshots/);
});

test('history json becomes .md with the same base name; bad snapshot skipped', async () => {
  const { old, out } = await fresh();
  const doc = { title: 'H', blocks: [P('b1', 'H', 'h1'), P('b2', 'Now.')], log: [] };
  await w(path.join(old, 'h', 'doc.json'), doc);
  await w(path.join(old, 'h', 'history', '20261023-100000-001.json'), { title: 'H', blocks: [P('b1', 'H', 'h1'), P('b2', 'Before.')] });
  await w(path.join(old, 'h', 'history', '20261023-110000-002.json'), doc);
  await w(path.join(old, 'h', 'history', '20261023-120000-003.json'), '{ not json');
  await w(path.join(old, 'h', 'history', 'notes.json'), { blocks: [] });
  const r = run(old, out);
  assert.equal(r.status, 0, r.stderr);
  const hist = path.join(out, '.ownwords', 'h', 'history');
  assert.deepEqual((await fs.readdir(hist)).sort(), ['20261023-100000-001.md', '20261023-110000-002.md']);
  assert.equal(await read(path.join(hist, '20261023-100000-001.md')), '# H\n\nBefore.\n');
  assert.equal(await read(path.join(hist, '20261023-110000-002.md')), await read(path.join(out, 'h.md')));
  assert.match(r.stderr, /20261023-120000-003\.json skipped/);
  assert.match(r.stdout, /h: 2 blocks, 0 groups, 2 snapshots/);
});

test('refuses to overwrite an existing .md; old folder untouched (byte compare)', async () => {
  const { old, out } = await fresh();
  await w(path.join(old, 'keep', 'doc.json'), { title: 'Keep', blocks: [P('b1', 'Keep', 'h1')] });
  await w(path.join(old, 'keep', 'ui.json'), { selection: null, picks: {} });
  await w(path.join(old, 'broken', 'doc.json'), '{ nope');
  await w(path.join(old, 'fresh', 'doc.json'), { title: 'Fresh', blocks: [P('b1', 'Fresh', 'h1')] });
  await w(path.join(out, 'keep.md'), 'Mine, do not touch.\n');
  const before = await dump(old);
  const r = run(old, out);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /skip keep: exists/);
  assert.match(r.stdout, /skip broken: doc\.json unreadable/);
  assert.match(r.stdout, /fresh: 1 blocks/);
  assert.equal(await read(path.join(out, 'keep.md')), 'Mine, do not touch.\n');
  await assert.rejects(fs.access(path.join(out, '.ownwords', 'keep')));
  assert.deepEqual(await dump(old), before);
  // A second run skips everything that exists now.
  const r2 = run(old, out);
  assert.equal(r2.status, 1);
  assert.match(r2.stdout, /skip fresh: exists/);
});

const serverReady = /OWNWORDS_DIR/.test(readFileSync(path.join(root, 'server.js'), 'utf8'));

test('migrated piece served by the real server: group not stale, no extra snapshot on first read',
  { skip: serverReady ? false : 'server not ready' }, async () => {
    const { old, out } = await fresh();
    const doc = {
      title: 'Art',
      blocks: [P('b1', 'Art', 'h1'), P('b2', 'One.\n\nTwo.', 'p', { options: [{ text: 'X.\n\nY.', note: 'n' }] }), P('b3', 'End.')],
      log: [{ at: '2026-10-23T10:00:00Z', note: 'start' }],
    };
    await w(path.join(old, 'art', 'doc.json'), doc);
    await w(path.join(old, 'art', 'ui.json'), { selection: null, picks: { b2: 1 } });
    await w(path.join(old, 'art', 'history', '20261023-100000-001.json'), { title: 'Art', blocks: [P('b1', 'Art', 'h1'), P('b2', 'Old.')] });
    await w(path.join(old, 'art', 'history', '20261023-100100-002.json'), doc);
    assert.equal(run(old, out).status, 0);

    const child = spawn(process.execPath, ['server.js', out], {
      cwd: root, env: { ...process.env, PORT: '0', OWNWORDS_DIR: '' },
    });
    try {
      const base = await new Promise((resolve, reject) => {
        let buf = '';
        child.stdout.on('data', (d) => { buf += d; const m = buf.match(/http:\/\/127\.0\.0\.1:\d+/); if (m) resolve(m[0]); });
        child.on('exit', (c) => reject(new Error('server exited ' + c)));
      });
      const body = await (await fetch(base + '/api/doc/art')).json();
      assert.deepEqual(body.doc.stale, []);
      const g = body.doc.blocks.find((b) => b.id === 'g1');
      assert.equal(g.text, 'One.\n\nTwo.');
      assert.equal(g.options.length, 1);
      assert.deepEqual(body.ui.picks, { g1: 1 });
      assert.equal(body.history.length, 2);
      assert.equal((await fs.readdir(path.join(out, '.ownwords', 'art', 'history'))).length, 2);
    } finally {
      child.kill();
    }
  });
