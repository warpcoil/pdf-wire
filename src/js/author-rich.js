/* ---------- authoring: rich text fields ----------
   Headings, paragraphs, list items, captions and table cells are edited in
   contenteditable fields, so single words can be bold, italic or linked.

   The draft keeps plain text (b.text, b.items, b.caption, b.rows), so everything
   that reads text keeps working. Beside it, links (b.links) and bold and italic
   marks (b.fmt) are anchored to their words: { text, n }, the n-th occurrence of
   those words across the block's texts (see resolveLinks and resolveMarks). A
   mark switches its words from the style around them: bold words in a regular
   paragraph, or regular words in a bold heading.

   For editing, anchors become positions, { k, s, e } (text k, characters s to e),
   which are easy to move when text is typed, split or joined; setAnchors turns
   them back into words. A field is drawn from the model and read back from the
   DOM after every edit, and redrawn only when what the browser made differs from
   how the model draws, so typing never moves the caret. */

const RICH = (b) => !!b && ['heading', 'paragraph', 'list', 'table', 'image'].includes(b.type);
/* the block's texts, in the order anchors count occurrences across */
function richTexts(b) {
  if (b.type === 'list') return b.items;
  if (b.type === 'table') return [b.caption || '', ...b.rows.flat()];
  if (b.type === 'image') return [b.caption || ''];
  return [b.text || ''];
}
function setRichText(b, k, s) {
  if (b.type === 'list') b.items[k] = s;
  else if (b.type === 'table') { if (k === 0) b.caption = s; else { const c = b.rows[0].length; b.rows[Math.floor((k - 1) / c)][(k - 1) % c] = s; } }
  else if (b.type === 'image') b.caption = s;
  else b.text = s;
}
/* the style a text is set in before marks: header cells and table captions are bold */
function slotBase(b, k) {
  if (b.type === 'table') {
    if (k === 0) return { bold: true, italic: false };
    const c = b.rows[0].length, r = Math.floor((k - 1) / c);
    return { bold: !!((b.headerRow && r === 0) || (b.headerCol && (k - 1) % c === 0)), italic: false };
  }
  if (b.type === 'image') return { bold: false, italic: false };
  const st = resolveStyle(b, author.doc || {}); return { bold: st.bold, italic: st.italic };
}

/* ---- anchors as positions ---- */
function anchorsOf(b) {
  const texts = richTexts(b), out = [];
  resolveLinks(texts, b.links, false).runs.forEach((rs, k) => rs.forEach((r) => out.push({ L: r.link, k, s: r.start, e: r.end })));
  resolveMarks(texts, b.fmt, false).flags.forEach((fl, k) => {
    for (const [bit, t] of [[1, 'b'], [2, 'i']]) {
      for (let j = 0; j < fl.length;) { if (!(fl[j] & bit)) { j++; continue; } let q = j; while (q < fl.length && fl[q] & bit) q++; out.push({ t, k, s: j, e: q }); j = q; }
    }
  });
  return out;
}
const placedLinks = (b) => new Set(resolveLinks(richTexts(b), b.links, false).runs.flat().map((r) => r.link));
/* positions -> b.links and b.fmt. Links that weren't placed before (their words had
   already gone) are kept, so the checks still report them. */
function setAnchors(b, anchors, unplaced) {
  const texts = richTexts(b), links = [], flags = texts.map((t) => new Uint8Array(t.length));
  for (const a of anchors) {
    const t = texts[a.k]; if (t == null) continue;
    let s = Math.max(0, a.s), e = Math.min(t.length, a.e);
    while (s < e && /\s/.test(t[s])) s++;
    while (e > s && /\s/.test(t[e - 1])) e--;
    if (e <= s) continue;
    if (a.L) {
      if (links.includes(a.L)) continue;
      a.L.text = t.slice(s, e); a.L.n = countBefore(texts, a.L.text, a.k, s); links.push(a.L);
    } else for (let j = s; j < e; j++) flags[a.k][j] |= a.t === 'i' ? 2 : 1;
  }
  const fmt = [];
  flags.forEach((fl, k) => {
    for (const [bit, t] of [[1, 'b'], [2, 'i']]) {
      for (let j = 0; j < fl.length;) {
        if (!(fl[j] & bit)) { j++; continue; }
        let q = j; while (q < fl.length && fl[q] & bit) q++;
        let s = j, e = q; while (s < e && /\s/.test(texts[k][s])) s++; while (e > s && /\s/.test(texts[k][e - 1])) e--;
        if (e > s) { const text = texts[k].slice(s, e); fmt.push({ text, n: countBefore(texts, text, k, s), t }); }
        j = q;
      }
    }
  });
  const order = b.links || [];
  b.links = order.filter((L) => links.includes(L) || (unplaced && unplaced.has(L))).concat(links.filter((L) => !order.includes(L)));
  b.fmt = fmt;
  if (!b.links.length) delete b.links;
  if (!b.fmt.length) delete b.fmt;
}
const unplacedOf = (b) => { const p = placedLinks(b); return new Set((b.links || []).filter((L) => !p.has(L))); };
const copyLink = (L) => ({ text: L.text, url: L.url, n: L.n });

/* one block receives the texts of `sources`, joined (heading, paragraph: sep ' ') or as
   items (list: sep null); returns its { links, fmt } */
function carryAnchors(sources, sep) {
  const out = []; let k = 0, off = 0;
  for (const s of sources) {
    if (!RICH(s)) continue;
    const texts = richTexts(s), anchors = anchorsOf(s);
    texts.forEach((t, i) => {
      if (sep != null && !t.trim()) return;
      for (const a of anchors) if (a.k === i) out.push(Object.assign({}, a, { k, s: a.s + off, e: a.e + off, L: a.L && copyLink(a.L) }));
      if (sep == null) k++; else off += t.length + sep.length;
    });
  }
  return out;
}

/* ---- the DOM side ---- */
const fieldLinks = new WeakMap();      // block -> the links its fields' data-l numbers refer to
function linkIdx(b, L) { let a = fieldLinks.get(b); if (!a) { a = []; fieldLinks.set(b, a); } let i = a.indexOf(L); if (i < 0) { i = a.length; a.push(L); } return i; }
function fieldNodes(b, k, texts, runs, flags) {
  const t = texts[k] || '', rs = runs[k] || [], fl = flags[k], out = [];
  const runAt = (i) => rs.find((r) => r.start <= i && i < r.end) || null;
  for (let p = 0; p < t.length;) {
    const run = runAt(p), f0 = fl[p]; let q = p + 1;
    while (q < t.length && runAt(q) === run && fl[q] === f0) q++;
    const s = t.slice(p, q);
    if (!run && !f0) out.push(document.createTextNode(s));
    else {
      const sp = el('span', {}, s);
      if (f0 & 1) sp.dataset.b = '1';
      if (f0 & 2) sp.dataset.i = '1';
      if (run) { sp.className = 'lnk'; sp.dataset.l = String(linkIdx(b, run.link)); }
      out.push(sp);
    }
    p = q;
  }
  return out;
}
function blockModel(b) {
  const texts = richTexts(b);
  return { texts, runs: resolveLinks(texts, b.links, false).runs, flags: resolveMarks(texts, b.fmt, false).flags };
}
/* redraw the fields of a block whose DOM differs from the model; the caret stays put */
function syncFields(b, M) {
  M = M || blockModel(b);
  for (const f of blockFields(b)) {
    const k = +f.dataset.k, want = el('div', {}, ...fieldNodes(b, k, M.texts, M.runs, M.flags));
    if (want.innerHTML === f.innerHTML) continue;
    const c = document.activeElement === f ? caretOf(f) : null;
    f.replaceChildren(...want.childNodes);
    if (c) setCaret(f, c.s, c.e);
  }
}
const blockFields = (b) => [...document.querySelectorAll('.blk[data-id="' + b.id + '"] .rich')];
const fieldAt = (id, k) => document.querySelector('.blk[data-id="' + id + '"] .rich[data-k="' + k + '"]');

function offsetIn(f, node, off) { const r = document.createRange(); r.selectNodeContents(f); try { r.setEnd(node, off); } catch (e) { return 0; } return r.toString().length; }
function caretOf(f) {
  const s = getSelection(); if (!s.rangeCount) return null;
  const r = s.getRangeAt(0); if (!f.contains(r.startContainer) || !f.contains(r.endContainer)) return null;
  return { s: offsetIn(f, r.startContainer, r.startOffset), e: offsetIn(f, r.endContainer, r.endOffset) };
}
function pointAt(f, pos) {             // a caret at pos stays with the text before it
  const w = document.createTreeWalker(f, NodeFilter.SHOW_TEXT); let acc = 0, last = null;
  for (let n = w.nextNode(); n; n = w.nextNode()) { if (acc + n.data.length >= pos) return [n, pos - acc]; acc += n.data.length; last = n; }
  return last ? [last, last.data.length] : [f, 0];
}
function setCaret(f, s, e) {
  const r = document.createRange(), a = pointAt(f, s), z = e === s ? a : pointAt(f, e);
  r.setStart(a[0], a[1]); r.setEnd(z[0], z[1]);
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
}
/* the field's text, with each character's marks and link */
function readField(f) {
  let t = ''; const fl = [], lk = [];
  const w = document.createTreeWalker(f, NodeFilter.SHOW_TEXT);
  const host = (n, a) => { const e = n.parentElement && n.parentElement.closest('[data-' + a + ']'); return e && e !== f && f.contains(e) ? e : null; };
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const bits = (host(n, 'b') ? 1 : 0) | (host(n, 'i') ? 2 : 0), le = host(n, 'l'), li = le ? +le.dataset.l : -1;
    t += n.data; for (let j = 0; j < n.data.length; j++) { fl.push(bits); lk.push(li); }
  }
  return { t, fl, lk };
}

/* after the browser edited field f: read it, tidy it, and store it */
function richInput(b, f) {
  const k = +f.dataset.k, R = readField(f);
  let c = caretOf(f);
  // no line breaks, non-breaking spaces or runs of spaces: the PDF has none, and anchors count words
  let t = ''; const fl = [], lk = [];
  for (let i = 0; i < R.t.length; i++) {
    let ch = R.t[i]; if (/[\u00A0\n\r\t]/.test(ch)) ch = ' ';
    if (ch === ' ' && t.endsWith(' ')) { if (c) { if (i < c.s) c.s--; if (i < c.e) c.e--; } continue; }
    t += ch; fl.push(R.fl[i]); lk.push(R.lk[i]);
  }
  const unplaced = unplacedOf(b);
  const anchors = anchorsOf(b).filter((a) => a.k !== k);
  for (const [bit, tt] of [[1, 'b'], [2, 'i']]) for (let j = 0; j < fl.length;) { if (!(fl[j] & bit)) { j++; continue; } let q = j; while (q < fl.length && fl[q] & bit) q++; anchors.push({ t: tt, k, s: j, e: q }); j = q; }
  const arr = fieldLinks.get(b) || [], seen = new Set();
  for (let j = 0; j < lk.length;) {
    const li = lk[j]; if (li < 0) { j++; continue; }
    let q = j + 1; while (q < lk.length && lk[q] === li) q++;
    const L = arr[li]; if (L && (b.links || []).includes(L) && !seen.has(L)) { seen.add(L); anchors.push({ L, k, s: j, e: q }); }
    j = q;
  }
  const before = (b.links || []).length;
  setRichText(b, k, t);
  setAnchors(b, anchors, unplaced);
  if ((b.links || []).length < before) announce('Link removed with its words.');
  syncFields(b);
  if (c && document.activeElement === f) { const now = caretOf(f); if (!now || now.s !== c.s || now.e !== c.e) setCaret(f, c.s, c.e); }
  if (b.type === 'table' && k === 0) { const cap = document.getElementById('tCap'); if (cap && document.activeElement !== cap) cap.value = b.caption; }
  changed('text');
  rememberSel(f);
}

/* ---- the field ---- */
function richField(b, k, attrs, keys) {
  const base = slotBase(b, k);
  const f = el('div', Object.assign({ class: 'tx rich', contenteditable: 'true', role: 'textbox', 'aria-multiline': 'false', spellcheck: 'true', 'data-k': String(k),
    'data-bb': base.bold ? '1' : null, 'data-bi': base.italic ? '1' : null }, attrs));
  f.addEventListener('beforeinput', (e) => {
    const t = e.inputType || '';
    if (t === 'insertParagraph' || t === 'insertLineBreak' || t.startsWith('format') || t.startsWith('history')) e.preventDefault();
  });
  f.addEventListener('input', (e) => { if (!e.isComposing) richInput(b, f); });
  f.addEventListener('compositionend', () => richInput(b, f));
  f.addEventListener('paste', (e) => {
    e.preventDefault();
    const s = ((e.clipboardData && e.clipboardData.getData('text/plain')) || '').replace(/\s+/g, ' ');
    if (s) document.execCommand('insertText', false, s);
  });
  f.addEventListener('drop', (e) => { const ty = [...(e.dataTransfer ? e.dataTransfer.types : [])]; if (!ty.includes(DT_BLOCK) && !ty.includes(DT_INSERT)) e.preventDefault(); });
  f.addEventListener('keydown', (e) => {
    const mod = (e.ctrlKey || e.metaKey) && !e.altKey, key = e.key.toLowerCase();
    if (mod && !e.shiftKey && (key === 'b' || key === 'i')) { e.preventDefault(); rememberSel(f); formatCommand(key); return; }
    if (mod && !e.shiftKey && key === 'u') { e.preventDefault(); return; }
    if (mod && !e.shiftKey && key === 'k') { e.preventDefault(); rememberSel(f); linkCommand(); return; }
    if (mod && (key === 'z' || key === 'y')) {       // the draft's own history: the field is redrawn as you type, so the browser's can't follow
      e.preventDefault(); e.stopPropagation();       // the redraw detaches this field: the document's shortcut handler mustn't undo again
      if (key === 'z' && !e.shiftKey) undo(); else redo();
      const g = fieldAt(b.id, k) || fieldsOf(b.id).find((x) => x.classList.contains('rich'));
      if (g) { g.focus(); setCaret(g, g.textContent.length, g.textContent.length); }
      return;
    }
    if (keys) keys(e, f);
  });
  f.addEventListener('focus', () => rememberSel(f));
  f.addEventListener('focusout', (e) => {
    const to = e.relatedTarget;
    if (author.lastText && author.lastText.el === f && !(to && to.closest && to.closest('.toolbar, .props'))) author.lastText.s = author.lastText.e;
  });
  const M = blockModel(b);
  f.append(...fieldNodes(b, k, M.texts, M.runs, M.flags));
  return f;
}
const richValue = (f) => f.textContent;
/* the whole block made bold (or italic, or not): marks of that kind go */
function dropMarks(b, prop) {
  const t = prop === 'bold' ? 'b' : prop === 'italic' ? 'i' : null;
  if (!t || !b.fmt) return;
  b.fmt = b.fmt.filter((m) => m.t !== t); if (!b.fmt.length) delete b.fmt;
}

/* the last place text was selected in, for the toolbar and Ctrl+B, Ctrl+I, Ctrl+K */
function rememberSel(f) {
  const w = f.closest('.blk'); if (!w) return;
  const c = caretOf(f) || { s: f.textContent.length, e: f.textContent.length }, was = author.lastText;
  author.lastText = { el: f, id: w.dataset.id, item: +f.dataset.k, s: c.s, e: c.e };
  const b = findBlock(w.dataset.id);                 // a list's panel shows the item the cursor is in
  if (b && b.type === 'list' && author.sel === b.id && was && was.id === b.id && was.item !== +f.dataset.k && document.getElementById('propIn')) renderProps();
  updateFormatButtons();
}
document.addEventListener('selectionchange', () => {
  const a = document.activeElement;
  if (a && a.classList && a.classList.contains('rich')) rememberSel(a);
});
function textSel(b) {
  const f = author.lastText;
  if (!f || !b || f.id !== b.id || !f.el.isConnected || f.e <= f.s) return null;
  return f;
}
/* B and I in the toolbar show the selected words' style when words are selected */
function updateFormatButtons() {
  const b = author.doc && findBlock(author.sel), f = textSel(b);
  if (!f) { if (b && !isTexty(b)) ['tbBold', 'tbItalic'].forEach((id) => { const x = document.getElementById(id); if (x) x.disabled = true; }); return; }
  ['tbBold', 'tbItalic'].forEach((id) => { const x = document.getElementById(id); if (x) x.disabled = false; });
  const texts = richTexts(b), t = texts[f.item] || '', fl = resolveMarks(texts, b.fmt, false).flags[f.item], base = slotBase(b, f.item);
  for (const [bit, id, on] of [[1, 'tbBold', base.bold], [2, 'tbItalic', base.italic]]) {
    let all = true; for (let j = f.s; j < f.e; j++) if (!/\s/.test(t[j]) && on === !!(fl[j] & bit)) { all = false; break; }
    const btn = document.getElementById(id); if (btn) btn.setAttribute('aria-pressed', all ? 'true' : 'false');
  }
}

/* Bold or italic: on the selected words, or on the whole block when no words are selected */
function formatCommand(key) {
  const b = author.doc && findBlock(author.sel), f = textSel(b), t = key === 'b' ? 'b' : 'i', bit = t === 'b' ? 1 : 2;
  const name = t === 'b' ? 'Bold' : 'Italic', prop = t === 'b' ? 'bold' : 'italic';
  if (!f) {
    if (!b || !isTexty(b)) { announce('Select words, or a heading, paragraph or list, first.'); return; }
    const on = !resolveStyle(b, author.doc)[prop];
    styleSelected(prop, on);
    announce(name + (on ? ' on' : ' off') + ' for the whole block.');
    return;
  }
  const texts = richTexts(b), k = f.item, txt = texts[k], base = slotBase(b, k)[prop];
  const fl = resolveMarks(texts, b.fmt, false).flags[k];
  let all = true; for (let j = f.s; j < f.e; j++) if (!/\s/.test(txt[j]) && base === !!(fl[j] & bit)) { all = false; break; }
  const want = !all;                                 // what the words become
  commitHistory();                                   // typing before it is a step of its own
  const unplaced = unplacedOf(b), out = [];
  for (const a of anchorsOf(b)) {
    if (a.L || a.t !== t || a.k !== k || a.e <= f.s || a.s >= f.e) { out.push(a); continue; }
    if (a.s < f.s) out.push({ t, k, s: a.s, e: f.s });
    if (a.e > f.e) out.push({ t, k, s: f.e, e: a.e });
  }
  if (want !== base) out.push({ t, k, s: f.s, e: f.e });
  setAnchors(b, out, unplaced);
  // every word switched in a heading, paragraph or list: that is the block's style
  let flipped = false;
  if (isTexty(b) && (b.fmt || []).some((m) => m.t === t)) {
    const fl2 = resolveMarks(texts, b.fmt, false).flags;
    if (texts.every((s) => s.trim()) && texts.every((s, i) => s.split('').every((ch, j) => /\s/.test(ch) || fl2[i][j] & bit))) { b.style[prop] = !base; dropMarks(b, prop); flipped = true; }
  }
  const keep = { s: f.s, e: f.e }, wasIn = document.activeElement === f.el;
  changed(flipped ? 'sheet' : 'format');             // not 'text': a format change is an undo step at once
  const g = fieldAt(b.id, k);
  if (g) {
    if (g === f.el) syncFields(b);
    if (wasIn || !document.activeElement || document.activeElement === document.body || g !== f.el) { g.focus(); setCaret(g, keep.s, keep.e); }
    author.lastText = { el: g, id: b.id, item: k, s: keep.s, e: keep.e };
  }
  updateFormatButtons();
  announce(name + (want ? ' on' : ' off') + ': “' + clip(txt.slice(keep.s, keep.e).trim(), 60) + '”.');
}

/* ---- tables: anchors follow their cells through row and column changes ----
   The operation runs on the cells with an invisible marker in front of each one's text,
   naming the text it was (\u0001k\u0002). Afterwards the markers show where each old
   text went, and at which offset (a merge puts two texts in one cell), so links and
   marks move with their words, and those in deleted cells go. */
const MARK_RE = /\u0001(\d+)\u0002/g;
function markedCells(b) {
  const cols = b.rows[0].length;
  return b.rows.map((row, r) => row.map((t, c) => (t.trim() ? '\u0001' + (1 + r * cols + c) + '\u0002' + t : t)));
}
/* where each old text went: k -> { text index in `marked`, offset } */
function markerMap(marked) {
  const at = new Map();
  marked.forEach((s, i) => {
    let removed = 0;
    s.replace(MARK_RE, (m, k, p) => { at.set(+k, { i, off: p - removed }); removed += m.length; return ''; });
  });
  return at;
}
function moveAnchors(anchors, at, base) {
  const out = [];
  for (const a of anchors) {
    if (a.k === 0 && base === 1) { out.push(a); continue; }       // the caption stays where it is
    const to = at.get(a.k); if (!to) continue;
    out.push(Object.assign({}, a, { k: to.i + base, s: a.s + to.off, e: a.e + to.off }));
  }
  return out;
}
function tableEdit(b, fn) {
  const unplaced = unplacedOf(b), anchors = anchorsOf(b);
  b.rows = markedCells(b);
  fn();
  const at = markerMap(b.rows.flat());
  b.rows = b.rows.map((row) => row.map((t) => t.replace(MARK_RE, '')));
  setAnchors(b, moveAnchors(anchors, at, 1), unplaced);
}
/* a table becomes paragraphs, one per row: each gets its words' links and marks */
function tableToParagraphAnchors(b, joinRow) {
  const anchors = anchorsOf(b), marked = markedCells(b).map(joinRow);
  const at = markerMap(marked);
  return (p, i) => setAnchors(p, moveAnchors(anchors, at, 0).filter((a) => a.k === i).map((a) => Object.assign({}, a, { k: 0, L: a.L && copyLink(a.L) })));
}
