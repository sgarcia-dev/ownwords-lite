// package.json says "type": "module". diff.js is a classic browser script,
// so importing it runs it and it attaches OW to globalThis.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/diff.js';

const OW = globalThis.OW;

const join = (parts, types) => parts.filter((p) => types.includes(p.type)).map((p) => p.text).join('');

test('identical text is one same part', () => {
  assert.deepEqual(OW.diffWords('Hello, world.', 'Hello, world.'), [{ type: 'same', text: 'Hello, world.' }]);
  assert.equal(OW.renderDiff('Hello', 'Hello'), '<p>Hello</p>');
});

test('one word changed shows only that word as del then add', () => {
  const parts = OW.diffWords('The quick brown fox', 'The slow brown fox');
  assert.deepEqual(parts, [
    { type: 'same', text: 'The ' },
    { type: 'del', text: 'quick' },
    { type: 'add', text: 'slow' },
    { type: 'same', text: ' brown fox' },
  ]);
  assert.equal(
    OW.renderDiff('The quick brown fox', 'The slow brown fox'),
    '<p>The <del class="ow-del">quick</del><ins class="ow-ins">slow</ins> brown fox</p>'
  );
});

test('punctuation change does not mark the word', () => {
  const parts = OW.diffWords('Well, yes', 'Well. yes');
  assert.deepEqual(parts, [
    { type: 'same', text: 'Well' },
    { type: 'del', text: ',' },
    { type: 'add', text: '.' },
    { type: 'same', text: ' yes' },
  ]);
});

test('insertion at start and end', () => {
  assert.deepEqual(OW.diffWords('world', 'Hello world'), [
    { type: 'add', text: 'Hello ' },
    { type: 'same', text: 'world' },
  ]);
  assert.deepEqual(OW.diffWords('Hello', 'Hello world'), [
    { type: 'same', text: 'Hello' },
    { type: 'add', text: ' world' },
  ]);
});

test('deletion keeps the old text recoverable', () => {
  const parts = OW.diffWords('one two three', 'one three');
  assert.equal(join(parts, ['same', 'del']), 'one two three');
  assert.equal(join(parts, ['same', 'add']), 'one three');
});

test('null old is all insertion, null new is all deletion', () => {
  assert.deepEqual(OW.diffWords(null, 'new text'), [{ type: 'add', text: 'new text' }]);
  assert.deepEqual(OW.diffWords('old text', null), [{ type: 'del', text: 'old text' }]);
  assert.equal(OW.renderDiff(null, 'new'), '<p><ins class="ow-ins">new</ins></p>');
  assert.equal(OW.renderDiff('old', null), '<p><del class="ow-del">old</del></p>');
  assert.equal(OW.renderDiff(null, null), '');
});

test('blank lines become paragraph breaks and single newlines become br', () => {
  assert.equal(OW.renderDiff('A\n\nB', 'A\n\nB'), '<p>A</p><p>B</p>');
  assert.equal(OW.renderDiff('A\nB', 'A\nB'), '<p>A<br>B</p>');
  assert.equal(OW.renderDiff('A\r\n\r\nB', 'A\r\n\r\nB'), '<p>A</p><p>B</p>');
});

test('breaks inside an insertion stay outside the tags', () => {
  const html = OW.renderDiff('A', 'A\n\nB');
  assert.equal(html, '<p>A</p><p><ins class="ow-ins">B</ins></p>');
});

test('HTML is escaped', () => {
  const html = OW.renderDiff('a <b>x</b> & "q"', 'a <i>x</i> & "q"');
  assert.ok(!html.includes('<b>'));
  assert.ok(!html.includes('<i>'));
  assert.ok(html.includes('&lt;<del class="ow-del">b</del><ins class="ow-ins">i</ins>&gt;x'));
  assert.ok(!/<(?!\/?(p|br|del|ins)\b)/.test(html));
  assert.equal(OW.renderDiff('<script>', '<script>'), '<p>&lt;script&gt;</p>');
  assert.ok(html.includes('&amp;'));
  assert.ok(html.includes('&quot;q&quot;'));
});

test('adjacent changed words merge into one del and one add', () => {
  const parts = OW.diffWords('a b c', 'x y c');
  assert.deepEqual(parts, [
    { type: 'del', text: 'a b' },
    { type: 'add', text: 'x y' },
    { type: 'same', text: ' c' },
  ]);
});

test('empty strings give no parts', () => {
  assert.deepEqual(OW.diffWords('', ''), []);
});
