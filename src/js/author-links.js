/* ---------- authoring: links ----------
   A link belongs to the words it covers: b.links = [{ text, url, n }], where n
   says which occurrence of those words it is (0 is the first; occurrences are
   counted across all the block's texts, in order: see richTexts). Bold and
   italic marks (b.fmt) are anchored the same way: see author-rich.js. If a
   link's words are lost (a split, a table edit, an import), the checks before
   export say so, and the properties panel offers to remove it. */
const LINKABLE = (b) => RICH(b);
const linkTexts = (b) => richTexts(b);
const linkRuns = (b) => resolveLinks(linkTexts(b), b.links, false);
function countBefore(texts, needle, item, pos) {
  let n = 0;
  occurrences(texts, needle, (i, at) => { if (i > item || (i === item && at >= pos)) return true; n++; return false; });
  return n;
}
function normUrl(s) {
  s = String(s || '').trim();
  if (!s) return '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return s;
  if (/^[^\s@/]+@[^\s@/]+\.[a-z]{2,}$/i.test(s)) return 'mailto:' + s;
  return 'https://' + s.replace(/^\/+/, '');
}
const validUrl = (u) => /^https?:\/\/[^\s/?#.]+(\.[^\s/?#.]+)+(:\d+)?([/?#]\S*)?$/i.test(u || '') || /^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(u || '');
function linkAt(b, item, pos) {
  return (linkRuns(b).runs[item] || []).find((r) => r.start <= pos && pos <= r.end) || null;
}
/* a new link on the selected words; links it overlaps are replaced */
function addLink(b, item, start, end) {
  const texts = linkTexts(b), t = texts[item] || '';
  while (start < end && /\s/.test(t[start])) start++;
  while (end > start && /\s/.test(t[end - 1])) end--;
  if (end <= start) return null;
  const over = (linkRuns(b).runs[item] || []).filter((r) => r.start < end && start < r.end).map((r) => r.link);
  const text = t.slice(start, end);
  const L = { text, url: over.length === 1 ? over[0].url : '', n: countBefore(texts, text, item, start) };
  b.links = (b.links || []).filter((x) => !over.includes(x)).concat(L);
  return L;
}
/* links and marks for one block that receives the texts of `sources`, in order (combine,
   join). Occurrences are counted across the source texts, so it doesn't matter how they
   are joined. */
function carryAnchors(sources) {
  const links = [], fmt = []; let pre = [];
  for (const src of sources) {
    if (!RICH(src)) continue;
    const texts = richTexts(src), anchors = anchorsOf(src);
    texts.forEach((t, i) => {
      const all = pre.concat([t]);
      for (const a of anchors) {
        if (a.k !== i) continue;
        const text = t.slice(a.s, a.e), n = countBefore(all, text, pre.length, a.s);
        if (a.L) links.push({ text, url: a.L.url, n }); else fmt.push({ text, n, t: a.t });
      }
      pre = all;
    });
  }
  return { links, fmt };
}
function putAnchors(b, o) {
  if (o.links && o.links.length) b.links = o.links; else delete b.links;
  if (o.fmt && o.fmt.length) b.fmt = o.fmt; else delete b.fmt;
}
/* split a heading or paragraph at [a, z): the text after goes to nb, with its links and
   marks. A link the split cuts through is removed, and returned; a mark is split. */
function splitAnchors(b, nb, a, z) {
  const unplaced = unplacedOf(b), keep = [], move = [], cut = [];
  for (const x of anchorsOf(b)) {
    if (x.e <= a) keep.push(x);
    else if (x.s >= z) move.push(Object.assign({}, x, { s: x.s - z, e: x.e - z }));
    else if (x.L) cut.push(x.L);
    else { if (x.s < a) keep.push({ t: x.t, k: 0, s: x.s, e: a }); if (x.e > z) move.push({ t: x.t, k: 0, s: 0, e: x.e - z }); }
  }
  const t = b.text;
  b.text = t.slice(0, a); nb.text = t.slice(z);
  setAnchors(b, keep, unplaced); setAnchors(nb, move);
  return cut;
}
/* a list item split at [a, z): the text after becomes item k + 1 */
function splitItem(b, k, a, z) {
  const unplaced = unplacedOf(b), out = [], cut = [];
  for (const x of anchorsOf(b)) {
    if (x.k < k || (x.k === k && x.e <= a)) out.push(x);
    else if (x.k > k) out.push(Object.assign({}, x, { k: x.k + 1 }));
    else if (x.s >= z) out.push(Object.assign({}, x, { k: k + 1, s: x.s - z, e: x.e - z }));
    else if (x.L) cut.push(x.L);
    else { if (x.s < a) out.push({ t: x.t, k, s: x.s, e: a }); if (x.e > z) out.push({ t: x.t, k: k + 1, s: 0, e: x.e - z }); }
  }
  const t = b.items[k], lv = levelsOf(b);
  b.items[k] = t.slice(0, a); b.items.splice(k + 1, 0, t.slice(z));
  lv.splice(k + 1, 0, lv[k]); setLevels(b, lv);
  setAnchors(b, out, unplaced);
  return cut;
}
/* list item k removed */
function removeItem(b, k) {
  const unplaced = unplacedOf(b);
  const out = anchorsOf(b).filter((x) => x.k !== k).map((x) => (x.k > k ? Object.assign({}, x, { k: x.k - 1 }) : x));
  const lv = levelsOf(b);
  b.items.splice(k, 1); lv.splice(k, 1); setLevels(b, lv);
  setAnchors(b, out, unplaced);
}
/* text k of block b becomes paragraph p */
function slotAnchors(b, k, p) {
  setAnchors(p, anchorsOf(b).filter((x) => x.k === k).map((x) => Object.assign({}, x, { k: 0, L: x.L && copyLink(x.L) })));
}

/* ---- in the Write view ---- */
function linkCommand() {
  const b = author.doc && findBlock(author.sel), f = author.lastText;
  if (!b || !LINKABLE(b) || !f || f.id !== b.id || !f.el.isConnected) { announce('Select the words to link in a heading, paragraph, list, table or caption first.'); return; }
  if (f.e <= f.s) {
    const r = linkAt(b, f.item, f.s);
    if (r) { focusLink(b, r.link); return; }
    announce('Select the words to link first.'); f.el.focus(); return;
  }
  const L = addLink(b, f.item, f.s, f.e);
  if (!L) { announce('Select the words to link first.'); f.el.focus(); return; }
  changed('all');
  focusLink(b, L);
  announce('Link added to “' + clip(L.text, 60) + '”. Type where it goes.');
}
function focusLink(b, L) {
  renderProps();
  const i = (b.links || []).indexOf(L), inp = document.getElementById('propLink' + i);
  if (inp) { inp.focus(); inp.select(); }
}

/* ---- properties panel ---- */
function linkSection(b) {
  const sec = el('div', { class: 'propsec' }, el('h3', {}, 'Links'));
  const links = b.links || [];
  if (!links.length) {
    sec.append(el('p', { class: 'help', style: 'margin:0' }, 'Select words in the text, then choose Link in the toolbar or press Ctrl+K (⌘K on a Mac).'));
    return sec;
  }
  const { missing } = linkRuns(b);
  links.forEach((L, i) => {
    const id = 'propLink' + i;
    const inp = el('input', { type: 'url', id, class: 'input' + (validUrl(L.url) ? '' : ' bad'), value: L.url, placeholder: 'https://…', autocomplete: 'url', spellcheck: 'false' });
    inp.addEventListener('input', () => { L.url = inp.value.trim(); changed('text'); });
    inp.addEventListener('change', () => { L.url = normUrl(inp.value); inp.value = L.url; inp.classList.toggle('bad', !validUrl(L.url)); changed('text'); });
    const gone = missing.includes(L);
    sec.append(el('div', { class: 'field linkrow' },
      el('label', { for: id }, '“' + clip(L.text, 60) + '”'),
      inp,
      gone ? el('span', { class: 'errtext' }, 'These words are no longer in the text, so the link can’t be placed.') : null,
      el('button', { type: 'button', class: 'btn link', onclick: () => {
        b.links = links.filter((x) => x !== L); changed('all'); renderProps(); announce('Link removed.');
        const next = document.getElementById('propLink' + Math.min(i, b.links.length - 1)); if (next) next.focus();
      } }, 'Remove link')));
  });
  sec.append(el('p', { class: 'help', style: 'margin:8px 0 0' }, 'Links are underlined in the PDF, and each one is tagged so screen readers announce it.'));
  return sec;
}

/* ---- checks before export ---- */
function linkFindings(d, add) {
  for (const b of d.blocks) {
    if (!LINKABLE(b) || !(b.links || []).length || (b.type === 'image' && !b.showCaption)) continue;
    const { missing } = linkRuns(b);
    for (const L of b.links) {
      const where = L.url ? ' to ' + clip(L.url, 50) : '';
      if (missing.includes(L)) add('error', 'A link’s words are no longer in the text', '2.4.4', b.id, 'The link' + where + ' was on “' + clip(L.text, 50) + '”. Select the words again and add the link, or remove it in the properties panel.');
      else if (!L.url.trim()) add('error', 'Link on “' + clip(L.text, 40) + '” has no web address', '2.4.4', b.id, 'Type where it goes in the properties panel, or remove the link.');
      else if (!validUrl(L.url)) add('error', 'Link address isn’t a web or email address', '2.4.4', b.id, '“' + clip(L.url, 60) + '” should start with https://, http:// or mailto:.');
      if (VAGUE_LINKS.test(normText(L.text))) add('warning', 'Link text “' + normText(L.text) + '” is not descriptive', '2.4.4', b.id, 'Out of context, it doesn’t say where the link goes. Link the destination’s name instead.');
    }
  }
}
function sanitizeLinks(b) {
  const n = (v) => (Number.isInteger(v) && v > 0 ? v : 0);
  if (!LINKABLE(b) || !Array.isArray(b.fmt)) delete b.fmt;
  else { b.fmt = b.fmt.filter((m) => m && typeof m.text === 'string' && m.text.trim() && (m.t === 'b' || m.t === 'i')).map((m) => ({ text: m.text, n: n(m.n), t: m.t })); if (!b.fmt.length) delete b.fmt; }
  if (!LINKABLE(b) || !Array.isArray(b.links)) { delete b.links; return; }
  b.links = b.links.filter((L) => L && typeof L.text === 'string' && L.text.trim()).map((L) => ({ text: L.text, url: typeof L.url === 'string' ? L.url : '', n: n(L.n) }));
}
