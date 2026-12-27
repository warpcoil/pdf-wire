/* ---------- authoring: links ----------
   A link belongs to the words it covers: b.links = [{ text, url, n }], where n
   says which occurrence of those words it is (0 is the first; in a list,
   occurrences are counted across all the items, in order). Anchoring links to
   words rather than character offsets keeps them right through typing,
   splitting, combining and rebuilding. If the words are edited away, the
   checks before export say so, and the properties panel offers to remove it. */
const LINKABLE = (b) => !!b && (b.type === 'heading' || b.type === 'paragraph' || b.type === 'list');
const linkTexts = (b) => (b.type === 'list' ? b.items : [b.text || '']);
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
/* links for one block that receives the text of `sources`, in order (combine, join) */
function carryLinks(sources) {
  const out = []; let pre = [];
  for (const s of sources) {
    if (!LINKABLE(s)) continue;
    const texts = linkTexts(s), { runs } = linkRuns(s);
    texts.forEach((t, i) => {
      for (const r of runs[i]) out.push({ text: r.link.text, url: r.link.url, n: countBefore(pre.concat([t]), r.link.text, pre.length, r.start) });
      pre = pre.concat([t]);
    });
  }
  return out;
}
/* split a heading or paragraph at [a, z): links before stay, links after move to the new block */
function splitLinks(b, nb, a, z) {
  const { runs } = linkRuns(b), after = b.text.slice(z);
  const keep = [], move = [], cut = [];
  for (const r of runs[0]) (r.end <= a ? keep : r.start >= z ? move : cut).push(r);
  const missing = (b.links || []).filter((L) => !runs[0].some((r) => r.link === L));
  b.links = keep.map((r) => r.link).concat(missing);
  nb.links = move.map((r) => ({ text: r.link.text, url: r.link.url, n: countBefore([after], r.link.text, 0, r.start - z) }));
  return cut.map((r) => r.link);
}
/* one list item becomes one paragraph */
function itemLinks(b, k) {
  const { runs } = linkRuns(b), t = b.items[k];
  return (runs[k] || []).map((r) => ({ text: r.link.text, url: r.link.url, n: countBefore([t], r.link.text, 0, r.start) }));
}

/* ---- in the Write view: underline the linked words behind the textarea ---- */
function linkField(ta, b, item) {
  const hl = el('div', { class: 'txhl', 'aria-hidden': 'true' });
  const wrap = el('div', { class: 'txwrap' }, hl, ta);
  ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'textAlign'].forEach((k) => { hl.style[k] = ta.style[k]; });
  const remember = () => { author.lastText = { ta, id: b.id, item }; };
  ['focus', 'select', 'keyup', 'mouseup'].forEach((ev) => ta.addEventListener(ev, remember));
  ta.addEventListener('input', () => paintLinks(b));
  wrap.dataset.item = String(item);
  return wrap;
}
function paintLinks(b) {
  const w = document.querySelector('.blk[data-id="' + b.id + '"]'); if (!w) return;
  const { runs, missing } = linkRuns(b), texts = linkTexts(b);
  const state = String(missing.length);
  if (w.dataset.missing != null && w.dataset.missing !== state && author.sel === b.id) renderProps();   // keep the panel's "no longer in the text" right
  w.dataset.missing = state;
  w.querySelectorAll('.txwrap').forEach((wrap) => {
    const k = +wrap.dataset.item, t = texts[k] || '', hl = wrap.querySelector('.txhl');
    const parts = []; let p = 0;
    for (const r of runs[k] || []) { if (r.start > p) parts.push(t.slice(p, r.start)); parts.push(el('mark', { class: 'lnk' }, t.slice(r.start, r.end))); p = r.end; }
    parts.push(t.slice(p) + '\u200B');
    hl.replaceChildren(...parts);
  });
}
function linkCommand() {
  const f = author.lastText, b = f && findBlock(f.id);
  if (!b || !LINKABLE(b) || !f.ta.isConnected) { announce('Select the words to link in a heading, paragraph or list first.'); return; }
  const s = f.ta.selectionStart, e = f.ta.selectionEnd;
  if (s === e) {
    const r = linkAt(b, f.item, s);
    if (r) { selectBlock(b.id); focusLink(b, r.link); return; }
    announce('Select the words to link first.'); f.ta.focus(); return;
  }
  const L = addLink(b, f.item, s, e);
  if (!L) { announce('Select the words to link first.'); f.ta.focus(); return; }
  author.sel = b.id;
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
    if (!LINKABLE(b) || !(b.links || []).length) continue;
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
  if (!LINKABLE(b)) { delete b.links; return; }
  if (!Array.isArray(b.links)) { delete b.links; return; }
  b.links = b.links.filter((L) => L && typeof L.text === 'string' && L.text.trim()).map((L) => ({ text: L.text, url: typeof L.url === 'string' ? L.url : '', n: Number.isInteger(L.n) && L.n > 0 ? L.n : 0 }));
}
