/* Ownwords Lite: word diff. Works in the browser (window.OW) and under Node. */
(function (root) {
  'use strict';

  var OW = root.OW = root.OW || {};

  // Tokens: paragraph break, single newline, horizontal whitespace run,
  // a word (letters, digits, underscore, inner apostrophes), or one punctuation char.
  var TOKEN_RE = /\n{2,}|\n|[^\S\n]+|[\p{L}\p{N}_]+(?:['’][\p{L}\p{N}_]+)*|[^\s]/gu;
  var MAX_CELLS = 25e6;

  function norm(s) {
    return s == null ? '' : String(s).replace(/\r\n?/g, '\n');
  }

  function tokenize(s) {
    return norm(s).match(TOKEN_RE) || [];
  }

  function isSpace(t) {
    return /^[^\S\n]+$/.test(t);
  }

  // Returns per-token ops: { type: 'same'|'add'|'del', text }.
  function lcsOps(a, b) {
    var ops = [];
    var start = 0;
    var endA = a.length;
    var endB = b.length;
    while (start < endA && start < endB && a[start] === b[start]) start++;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }

    var i;
    for (i = 0; i < start; i++) ops.push({ type: 'same', text: a[i] });

    var n = endA - start;
    var m = endB - start;
    if (n === 0 || m === 0 || (n + 1) * (m + 1) > MAX_CELLS) {
      // Nothing to align, or too big for the table: replace the middle.
      for (i = start; i < endA; i++) ops.push({ type: 'del', text: a[i] });
      for (i = start; i < endB; i++) ops.push({ type: 'add', text: b[i] });
    } else {
      var w = m + 1;
      var dp = new Int32Array((n + 1) * w);
      var x, y;
      for (x = n - 1; x >= 0; x--) {
        for (y = m - 1; y >= 0; y--) {
          if (a[start + x] === b[start + y]) {
            dp[x * w + y] = dp[(x + 1) * w + y + 1] + 1;
          } else {
            var down = dp[(x + 1) * w + y];
            var right = dp[x * w + y + 1];
            dp[x * w + y] = down >= right ? down : right;
          }
        }
      }
      x = 0; y = 0;
      while (x < n && y < m) {
        if (a[start + x] === b[start + y]) {
          ops.push({ type: 'same', text: a[start + x] });
          x++; y++;
        } else if (dp[(x + 1) * w + y] >= dp[x * w + y + 1]) {
          ops.push({ type: 'del', text: a[start + x] });
          x++;
        } else {
          ops.push({ type: 'add', text: b[start + y] });
          y++;
        }
      }
      while (x < n) { ops.push({ type: 'del', text: a[start + x] }); x++; }
      while (y < m) { ops.push({ type: 'add', text: b[start + y] }); y++; }
    }

    for (i = endA; i < a.length; i++) ops.push({ type: 'same', text: a[i] });
    return ops;
  }

  function diffWords(a, b) {
    var ops = lcsOps(tokenize(a), tokenize(b));

    // A lone space kept between two changes reads better as part of the change.
    var k;
    for (k = 1; k < ops.length - 1; k++) {
      if (ops[k].type === 'same' && isSpace(ops[k].text) &&
          ops[k - 1].type !== 'same' && ops[k + 1].type !== 'same') {
        ops[k] = { type: 'both', text: ops[k].text };
      }
    }

    // Group: each change region becomes one deletion then one insertion.
    var parts = [];
    function push(type, text) {
      if (!text) return;
      var last = parts[parts.length - 1];
      if (last && last.type === type) last.text += text;
      else parts.push({ type: type, text: text });
    }
    var same = '';
    var del = '';
    var add = '';
    function flushChange() {
      push('del', del);
      push('add', add);
      del = '';
      add = '';
    }
    for (k = 0; k < ops.length; k++) {
      var op = ops[k];
      if (op.type === 'same') {
        flushChange();
        push('same', op.text);
      } else {
        if (op.type === 'del' || op.type === 'both') del += op.text;
        if (op.type === 'add' || op.type === 'both') add += op.text;
      }
    }
    flushChange();
    return parts;
  }

  function esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function renderDiff(oldText, newText) {
    var parts = diffWords(oldText, newText);
    if (!parts.length) return '';
    var html = '<p>';
    parts.forEach(function (part) {
      var open = '';
      var close = '';
      if (part.type === 'del') { open = '<del class="ow-del">'; close = '</del>'; }
      else if (part.type === 'add') { open = '<ins class="ow-ins">'; close = '</ins>'; }
      // Breaks go outside the tags so the HTML stays well nested.
      part.text.split(/(\n{2,}|\n)/).forEach(function (seg) {
        if (!seg) return;
        if (seg.charAt(0) === '\n') html += seg.length > 1 ? '</p><p>' : '<br>';
        else html += open + esc(seg) + close;
      });
    });
    return html + '</p>';
  }

  OW.diffWords = diffWords;
  OW.renderDiff = renderDiff;

  if (typeof module !== 'undefined' && module.exports) module.exports = OW;
})(typeof window !== 'undefined' ? window : globalThis);
