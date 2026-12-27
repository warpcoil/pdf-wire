// PDF Wire export smoke test.
//
// Opens index.html in headless Chromium, builds the sample draft once in every
// bundled font family (with bold and italic blocks, so all four styles are
// used) and runs each PDF through the app's own release-gate audit.
// Fails if any export throws or the audit reports an error, if the built-in
// interface fonts don't load, or if the page requests anything from another
// site (other than the visit counter, which the test blocks).
//
//   cd build && npm install && npx playwright install chromium
//   npm test                         (or: node smoke-test.mjs [index.html] [draft.pwj])
//
// PDF.js is built into index.html, so this runs offline. Each export is written
// to build/.cache/exports/ so it can also be checked with veraPDF:
//   python verapdf-check.py .cache/exports/*.pdf

import { chromium } from 'playwright';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer } from 'node:http';

const here = dirname(fileURLToPath(import.meta.url));
const html = resolve(process.argv[2] || join(here, '..', 'index.html'));
const draftPath = resolve(process.argv[3] || join(here, '..', 'examples', 'riverside-visitor-guide.pwj'));
const draft = JSON.parse(readFileSync(draftPath, 'utf8'));
draft.blocks.forEach((b, i) => {
  b.style = b.style || {};
  if (i % 3 === 1) b.style.bold = true;
  if (i % 3 === 2) b.style.italic = true;
});

const browser = await chromium.launch();
const page = await browser.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));

// Don't count test runs in site analytics. Apart from that counter, the page
// must load nothing from anywhere else: everything is built into index.html.
const external = [];
page.on('request', (r) => { const u = r.url(); if (!/^(file|data|blob):/.test(u) && !/\/\/counter\.warp\.co\.il\//.test(u)) external.push(u); });
await page.route(/counter\.warp\.co\.il/, (r) => r.abort());

await page.goto(pathToFileURL(html).href);
await page.waitForFunction(() => window.__app && window.pdfjsLib, null, { timeout: 30000 });

const results = await page.evaluate(async (draft) => {
  const { buildPdf, auditBytes } = window.__app;
  const out = [];
  for (const { key } of FONTMETA.families) {
    const d = JSON.parse(JSON.stringify(draft));
    d.font = key;
    try {
      const o = await buildPdf(d);
      const { C } = await auditBytes(o.bytes.slice());
      let s = ''; for (let i = 0; i < o.bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, o.bytes.subarray(i, i + 0x8000));
      out.push({ key, bytes: o.bytes.length, b64: btoa(s), errors: C.findings.filter((f) => f.severity === 'error').map((f) => f.title) });
    } catch (e) {
      out.push({ key, bytes: 0, errors: ['exception: ' + e.message] });
    }
  }
  return out;
}, draft);

// Links: the sample's three, and one long enough to cross a page break, which
// needs one link annotation on each page, all in the same Link tag.
const linkResults = await page.evaluate(async (draft) => {
  const { buildPdf, auditBytes } = window.__app;
  const words = Array.from({ length: 1500 }, (_, i) => 'word' + i);
  const long = Object.assign(JSON.parse(JSON.stringify(draft)), { blocks: [
    { id: 'h', type: 'heading', level: 1, text: 'A long link', style: {} },
    { id: 'p', type: 'paragraph', text: words.join(' '), style: {}, links: [{ text: words.slice(300, 1100).join(' '), url: 'https://riverside.example/long', n: 0 }] }] });
  const out = [];
  // words in their own style and links everywhere text can be: exported, then rebuilt from the export
  const rich = Object.assign({}, draft, { title: 'Rich text test', blocks: [
    { id: 'h', type: 'heading', level: 1, text: 'Rich text test', style: {} },
    { id: 'p', type: 'paragraph', text: 'Read this important notice before you visit. Fáilte romhat to everyone, and see the full timetable online.', style: {},
      fmt: [{ text: 'important notice', n: 0, t: 'b' }, { text: 'Fáilte romhat', n: 0, t: 'i' }], links: [{ text: 'full timetable', url: 'https://riverside.example/timetable', n: 0 }] },
    { id: 'l', type: 'list', marker: 'disc', items: ['Lending on the ground floor', 'Archives on the second floor'], style: {}, fmt: [{ text: 'Archives', n: 0, t: 'b' }] },
    { id: 'n', type: 'list', marker: 'decimal', items: ['Book a room', 'Choose a date', 'Choose a time', 'Bring your library card', 'Arrive ten minutes early'], levels: [0, 1, 2, 1, 0], style: {} },
    { id: 't', type: 'table', rows: [['Service', 'Where'], ['Room booking', 'Book a room online'], ['Archives', 'Second floor, bold and italic']], headerRow: true, headerCol: false,
      caption: 'Library services (see all services)', size: 10, headerFill: '', stripes: false, repeatHeader: true, style: {},
      links: [{ text: 'all services', url: 'https://riverside.example/services', n: 0 }, { text: 'Book a room', url: 'https://riverside.example/rooms', n: 0 }],
      fmt: [{ text: 'bold and italic', n: 0, t: 'b' }, { text: 'bold and italic', n: 0, t: 'i' }] }] });
  for (const [key, d] of [['links-sample', draft], ['links-long', long], ['rich-text', rich]]) {
    const o = await buildPdf(d);
    const { C } = await auditBytes(o.bytes.slice());
    const task = pdfjsLib.getDocument({ data: o.bytes.slice() }), doc = await task.promise, ann = [];
    for (let i = 1; i <= doc.numPages; i++) for (const a of await (await doc.getPage(i)).getAnnotations()) if (a.subtype === 'Link') ann.push({ page: i, url: a.url || a.unsafeUrl || '' });
    await task.destroy();
    let s = ''; for (let i = 0; i < o.bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, o.bytes.subarray(i, i + 0x8000));
    const fonts = [...new Set((s.match(/\/BaseFont \/[A-Z]{6}\+[A-Za-z0-9-]+/g) || []).map((x) => x.split('+')[1]))];
    let rebuilt = null;
    if (key === 'rich-text') {             // rebuild the export: the marks and links should come back on the same words
      const M = window.__app.remediate, pdf = await pdfjsLib.getDocument({ data: o.bytes.slice(), isEvalSupported: false }).promise;
      const X = await M.extractPdf(pdf), R = M.analyseLayout(X); M.remSource.X = X; M.remSource.renders = new Map();
      const r = await M.rebuildFromAnalysis('rich.pdf', X, R, null);
      const nl = r.blocks.find((x) => x.type === 'list' && x.items.includes('Choose a date'));
      rebuilt = { fmt: r.blocks.flatMap((x) => (x.fmt || []).map((m) => m.t + ':' + m.text)), links: r.blocks.flatMap((x) => (x.links || []).map((L) => L.url)), levels: nl ? JSON.stringify(nl.levels || []) : 'no list' };
      // the nested list's tags: each sub-list is an L inside its item's LBody
      const tree = await (await pdf.getPage(1)).getStructTree(), path = [];
      const walk = (n, up) => { for (const k of n.children || []) if (k.role) { if (k.role === 'L' && up.includes('LBody')) path.push(up.slice(-3).join('>') + '>L'); walk(k, up.concat(k.role)); } };
      walk(tree, []); rebuilt.nestedTags = path.length;
    }
    out.push({ key, bytes: o.bytes.length, b64: btoa(s), ann, fonts, rebuilt, errors: C.findings.filter((f) => f.severity === 'error').map((f) => f.title) });
  }
  return out;
}, draft);
await browser.close();

const outDir = join(here, '.cache', 'exports');
mkdirSync(outDir, { recursive: true });
let failed = 0;
for (const r of results) {
  if (r.b64) writeFileSync(join(outDir, r.key + '.pdf'), Buffer.from(r.b64, 'base64'));
  const ok = r.errors.length === 0;
  if (!ok) failed++;
  console.log(`${ok ? 'pass' : 'FAIL'}  ${r.key.padEnd(15)} ${String(r.bytes).padStart(7)} bytes  ${r.errors.join('; ')}`);
}
for (const r of linkResults) {
  writeFileSync(join(outDir, r.key + '.pdf'), Buffer.from(r.b64, 'base64'));
  const urls = r.ann.map((a) => a.url), pages = new Set(r.ann.map((a) => a.page));
  const has = (...u) => u.every((x) => urls.includes(x));
  const want = r.key === 'links-sample'
    ? urls.length === 4 && has('mailto:library@riverside.example', 'https://riverside.example/visit/access', 'https://riverside.example/local-history', 'https://riverside.example/holidays')
    : r.key === 'rich-text' ? urls.length === 3 && has('https://riverside.example/timetable', 'https://riverside.example/services', 'https://riverside.example/rooms')
    : urls.length >= 2 && pages.size === urls.length && urls.every((u) => u === 'https://riverside.example/long');
  if (!want) r.errors.push('unexpected link annotations: ' + JSON.stringify(r.ann));
  if (r.key !== 'links-long') {
    const need = r.key === 'rich-text' ? ['Regular', 'Bold', 'Italic', 'BoldItalic'] : ['Regular', 'Bold', 'Italic'];
    const missing = need.filter((v) => !r.fonts.some((f) => f.endsWith('-' + v)));
    if (missing.length) r.errors.push('bold or italic words not set in their font (missing ' + missing.join(', ') + '): ' + r.fonts.join(' '));
  }
  if (r.rebuilt) {
    const lostMarks = ['b:important notice', 'i:Fáilte romhat', 'b:Archives', 'b:bold and italic', 'i:bold and italic'].filter((m) => !r.rebuilt.fmt.includes(m));
    const lostLinks = ['https://riverside.example/timetable', 'https://riverside.example/services', 'https://riverside.example/rooms'].filter((u) => !r.rebuilt.links.includes(u));
    if (r.rebuilt.levels !== '[0,1,2,1,0]') r.errors.push('rebuilding the export got list levels ' + r.rebuilt.levels + ', not [0,1,2,1,0]');
    if (r.rebuilt.nestedTags !== 2) r.errors.push('expected 2 sub-lists tagged inside list bodies, found ' + r.rebuilt.nestedTags);
    if (lostMarks.length || lostLinks.length) r.errors.push('rebuilding the export lost ' + [...lostMarks, ...lostLinks].join(', ') + ' (kept: ' + JSON.stringify(r.rebuilt) + ')');
  }
  if (r.errors.length) failed++;
  console.log(`${r.errors.length ? 'FAIL' : 'pass'}  ${r.key.padEnd(15)} ${String(r.bytes).padStart(7)} bytes  ${r.errors.length ? r.errors.join('; ') : r.ann.length + ' link annotations on ' + pages.size + ' page(s)' + (r.rebuilt ? '; nested list tagged; bold, italic, links and list levels kept by Rebuild' : '')}`);
}
if (pageErrors.length) { console.log('page errors:', pageErrors); failed++; }
const fontsReady = await (async () => { const b = await chromium.launch(); const p = await b.newPage();
  await p.route(/counter\.warp\.co\.il/, (r) => r.abort()); await p.goto(pathToFileURL(html).href);
  const ok = await p.evaluate(async () => { const want = ['400 14px Inter', '600 14px Inter', '500 12px "JetBrains Mono"']; for (const f of want) await document.fonts.load(f); return want.every((f) => document.fonts.check(f)) && [...document.fonts].filter((f) => f.status === 'loaded').length >= 2; });
  await b.close(); return ok; })();
// Served from a web server, as on the live site, PDF.js runs in a real worker
// (opened from disk, Chromium runs it in the page instead). Every document
// shares that worker: opening one straight after another closes must work.
const workerCheck = await (async () => {
  const srv = createServer((q, s) => { s.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); s.end(readFileSync(html)); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const b = await chromium.launch(); const p = await b.newPage();
  try {
    await p.route(/counter\.warp\.co\.il/, (r) => r.abort());
    await p.goto('http://127.0.0.1:' + srv.address().port + '/');
    await p.waitForFunction(() => window.__app && window.pdfjsLib, null, { timeout: 30000 });
    return await p.evaluate(async (d) => {
      if (!pdfjsLib.GlobalWorkerOptions.workerPort) return 'PDF.js did not start a worker';
      try {
        for (let i = 0; i < 3; i++) {
          const o = await window.__app.buildPdf(d); await window.__app.auditBytes(o.bytes.slice());
          const pdf = await pdfjsLib.getDocument({ data: o.bytes }).promise;          // straight after the audit closed its copy
          await pdf.getPage(1); pdf.loadingTask.destroy();
        }
        return '';
      } catch (e) { return e.message.split('\n')[0]; }
    }, draft);
  } finally { await b.close(); srv.close(); }
})();
if (workerCheck) { console.log('FAIL  shared PDF.js worker: ' + workerCheck); failed++; }
else console.log('pass  shared PDF.js worker: documents open straight after another closes');
if (!fontsReady) { console.log('FAIL  the built-in interface fonts did not load'); failed++; }
if (external.length) { console.log('FAIL  requests to other sites:', [...new Set(external)]); failed++; }
const families = results.filter((r) => r.errors.length === 0).length;
console.log(`${families}/${results.length} font families exported and passed the audit` + (failed ? '' : '; interface fonts built in, nothing loaded from other sites'));
process.exit(failed ? 1 : 0);
