/* ---------- remediation: keeping tag-in-place work ----------
   The tagging state is plain JSON: the snapshot undo already uses, plus the title and language.
   The original PDF is kept beside it, because the tags point into its content.
   In this browser: IndexedDB, saved as you work (PDFs are too big for localStorage).
   As a file: a .pwj draft with the PDF inside, opened like any other draft.
   On opening, the PDF is analysed again and the saved tags are put back. Each tag names
   content units by number, so the unit count of every page is saved too: if it differs
   (a different PDF, or a PDF Wire that numbers units differently) nothing is restored. */

const TAG_DB = 'pdfwire-tagging', TAG_STORE = 'draft';
let tagDraftMeta = null;            // { name, title, tags, saved } of the draft kept in this browser
let rtSaveTimer = null, rtStored = null;

function tagDbRun(mode, fn) {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) { reject(new Error('no IndexedDB')); return; }
    const open = indexedDB.open(TAG_DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(TAG_STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction(TAG_STORE, mode), store = tx.objectStore(TAG_STORE);
      const r = fn(store);                                   // a request, or a list of them
      tx.oncomplete = () => { db.close(); resolve(Array.isArray(r) ? r.map((q) => q.result) : r && r.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

function tagDraftState() {
  const T = rt.T;
  return { format: 'pwj-tag', version: 1, name: T.name, title: T.title, lang: T.lang, page: rt.page, saved: new Date().toISOString(),
    size: T.bytes.length, units: T.model.map((m) => m.units.length), snap: JSON.parse(rtSnap()) };
}
const tagCount = (st) => st.snap.blocks.filter((b) => b.role !== 'Artifact').length;
function validTagDraft(d) {
  return !!(d && d.format === 'pwj-tag' && d.version === 1 && typeof d.name === 'string' && Array.isArray(d.units) &&
    d.snap && Array.isArray(d.snap.blocks) && Array.isArray(d.snap.arts) && Array.isArray(d.snap.restored));
}

function rtSaveNote(t) { const c = $('#rtSaveChip'); if (c) c.textContent = t; }
function rtSaveSoon() { if (!rt.T) return; clearTimeout(rtSaveTimer); rtSaveTimer = setTimeout(rtSaveNow, 600); }
async function rtSaveNow() {
  clearTimeout(rtSaveTimer); rtSaveTimer = null;
  const T = rt.T; if (!T) return;
  const st = tagDraftState();
  try {
    await tagDbRun('readwrite', (s) => {
      if (rtStored !== T) s.put(T.bytes, 'pdf');       // the PDF once per tagging session, the state every time
      return s.put(st, 'state');
    });
    rtStored = T;
    tagDraftMeta = { name: st.name, title: st.title, tags: tagCount(st), saved: st.saved };
    rtSaveNote('Kept in this browser');
  } catch (e) {
    console.warn(e);
    rtSaveNote('Not kept in this browser: use Save draft');
  }
}
async function loadTagDraftMeta() {
  try {
    const st = await tagDbRun('readonly', (s) => s.get('state'));
    tagDraftMeta = validTagDraft(st) ? { name: st.name, title: st.title, tags: tagCount(st), saved: st.saved } : null;
  } catch (e) { tagDraftMeta = null; }
  return tagDraftMeta;
}
async function discardTagDraft() {
  try { await tagDbRun('readwrite', (s) => { s.delete('pdf'); return s.delete('state'); }); } catch (e) { /* nothing kept */ }
  tagDraftMeta = null; rtStored = null;
}

/* the PDF and its tagging state -> the tagging screen, as it was */
async function resumeTagging(st, bytes) {
  const dlg = $('#remDialog'), body = $('#remBody'), foot = $('#remFoot');
  const status = el('p', { role: 'status', class: 'small muted' }, 'Opening “' + st.name + '”…');
  $('#remTitle').textContent = 'Continue tagging';
  fill(body, status); foot.replaceChildren();
  if (!dlg.open) dlg.showModal();
  try {
    if (!pdfjsLib) throw new Error('the PDF engine (PDF.js) did not start');
    if (st.size && st.size !== bytes.length) throw new Error('the PDF kept with it is incomplete');
    const pdf = await pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
    const X = await extractPdf(pdf, { progress: (i, n) => { if (n > 4) status.textContent = 'Reading page ' + i + ' of ' + n + '…'; } });
    const R = analyseLayout(X);
    if (remSource.pdf) { try { remSource.pdf.loadingTask.destroy(); } catch (e) { /* ignore */ } }
    Object.assign(remSource, { name: st.name, pdf, X, R, bytes: bytes.slice(), renders: new Map() });
    const T = await prepareTagging(st.name, bytes, X, (t) => { status.textContent = t; });
    const same = T.model.length === st.units.length && T.model.every((m, i) => m.units.length === st.units[i]);
    if (!same) throw new Error('its tags no longer line up with the PDF. It may have been saved by a different version of PDF Wire');
    T.title = st.title || T.title; T.lang = st.lang || '';
    dlg.close();
    enterRetag(T, { quiet: true });
    rt.page = Math.min(Math.max(0, st.page || 0), T.Xp.pages.length - 1);
    rtApply(JSON.stringify(st.snap));
    rtStored = null; rtSaveNow();
    announce('Tagging of ' + st.name + ' restored: ' + plural(T.blocks.filter((b) => b.role !== 'Artifact').length, 'tag') + '.');
  } catch (err) {
    console.error(err);
    fill(body, el('div', { class: 'alert', role: 'alert' }, 'This tagging draft can’t be opened: ' + (err && err.message || err) + '.'));
    fill(foot, el('button', { type: 'button', class: 'btn push', onclick: () => dlg.close() }, 'Close'));
  }
}
async function continueTagDraft() {
  try {
    const [st, bytes] = await tagDbRun('readonly', (s) => [s.get('state'), s.get('pdf')]);
    if (!validTagDraft(st) || !bytes) throw new Error('nothing is kept');
    await resumeTagging(st, new Uint8Array(bytes));
  } catch (e) { showError('The tagging kept in this browser can’t be opened (' + (e && e.message || e) + ').'); }
}

/* as a file */
function bytesToB64(u) { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }
async function saveTagDraftFile() {
  if (!rt.T) return;
  const st = tagDraftState(); st.pdf = bytesToB64(rt.T.bytes);
  const data = JSON.stringify(st), base = slug(rt.T.title || rt.T.name.replace(/\.pdf$/i, '')) + '-tagging';
  try { await saveFile(base + '.pwj', data, 'application/json'); announce('Tagging draft saved.'); rtSaveNote('Draft saved to a file'); }
  catch (e) {
    if (e && e.code === 'rejected_extension') draftExtensionBlocked(data, base);
    else if (e && e.code !== 'declined') alert('The draft could not be saved here (' + (e.code || 'unavailable') + '). It is still kept in this browser.');
  }
}
function openTagDraft(d) {
  if (!validTagDraft(d) || typeof d.pdf !== 'string') throw new Error('not a tagging draft');
  let bytes; try { bytes = b64bytes(d.pdf); } catch (e) { throw new Error('the PDF inside is damaged'); }
  resumeTagging(d, bytes);
}

function tagDraftCard() {
  const m = tagDraftMeta; if (!m) return null;
  const when = new Date(m.saved);
  return el('div', { class: 'card' }, el('h3', {}, 'Continue tagging'),
    el('p', {}, '“' + clip(m.name, 70) + '”, ' + plural(m.tags, 'tag') + ', last changed ' + when.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) + '. Kept in this browser.'),
    el('div', { class: 'actions' },
      el('button', { type: 'button', class: 'btn primary', onclick: continueTagDraft }, 'Continue tagging'),
      el('button', { type: 'button', class: 'btn', onclick: async () => {
        if (!confirm('Discard the tagging of “' + m.name + '”? This can’t be undone.')) return;
        await discardTagDraft(); renderHome(); announce('Tagging discarded.');
      } }, 'Discard')));
}

document.addEventListener('input', () => { if (state.mode === 'retag') rtSaveSoon(); }, true);
document.addEventListener('change', () => { if (state.mode === 'retag') rtSaveSoon(); }, true);
window.addEventListener('pagehide', () => { if (rtSaveTimer) rtSaveNow(); });
$('#rtSaveBtn').addEventListener('click', saveTagDraftFile);
loadTagDraftMeta().then(() => { if (state.mode === 'home') renderHome(); });
