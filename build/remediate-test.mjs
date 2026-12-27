// PDF Wire remediation test.
//
// Runs both remediation methods on every PDF given (default: the PDFs in
// examples/ and examples/remediation/) in headless Chromium, using the app's
// own code from index.html:
//
//   rebuild       analyse -> rebuild as a draft -> describe images -> export -> release-gate audit
//   tag in place  probe -> analyse -> tag model -> describe images -> write -> audit
//
// Every image gets a placeholder description, a missing language is set to
// en-GB, and a document with no H1 gets one (rebuild: a title heading is
// added; tag in place: the first heading or paragraph is tagged H1), standing
// in for the person doing the review. Tag in place can't add text, so a PDF
// with no text at all (vector-chart.pdf) is expected to fail only on its H1. Fails if either
// method throws or its output has an audit error. The rebuilt and tagged files are
// written to build/.cache/remediated/ so they can also be checked with
// build/check-tagged.py, which doesn't share any code with the app:
//
//   cd build && npm install && npx playwright install chromium
//   node remediate-test.mjs [file.pdf ...]
//   python check-tagged.py .cache/remediated/*-tagged.pdf
//
// PDF.js and pdf-lib are built into index.html, so this runs offline.

import { chromium } from 'playwright';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve, dirname, join, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const html = join(root, 'index.html');
const outDir = join(here, '.cache', 'remediated');
mkdirSync(outDir, { recursive: true });
const list = (d) => readdirSync(d).filter((f) => f.endsWith('.pdf')).map((f) => join(d, f));
const files = process.argv.length > 2 ? process.argv.slice(2).map((f) => resolve(f)) : [...list(join(root, 'examples')), ...list(join(root, 'examples', 'remediation'))];

const browser = await chromium.launch();
const page = await browser.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.route(/counter\.warp\.co\.il|fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
await page.goto(pathToFileURL(html).href);
await page.waitForFunction(() => window.__app && window.pdfjsLib, null, { timeout: 30000 });

// what tag in place must get right in particular files
const EXPECT = {
  // three sub-lists, each tagged inside its item; each table row was one TJ, and every cell must still get only its own text
  'nested-lists-tj-table.pdf': { subLists: 3, sharedCells: 0, tableCells: 15 },
};
let failed = 0;
for (const f of files) {
  const b64 = readFileSync(f).toString('base64');
  const r = await page.evaluate(async (b64) => {
    const bin = atob(b64), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    const { buildPdf, auditBytes, remediate: M } = window.__app;
    const errs = (C) => C.findings.filter((x) => x.severity === 'error').map((x) => x.title);
    const out = {};
    const pdf = await pdfjsLib.getDocument({ data: u.slice(), isEvalSupported: false }).promise;
    const X = await M.extractPdf(pdf);
    const R = M.analyseLayout(X);
    M.remSource.X = X; M.remSource.renders = new Map();
    out.found = { pages: X.numPages, blocks: R.blocks.length, headings: R.blocks.filter((b) => b.kind === 'heading').length, tables: R.blocks.filter((b) => b.kind === 'table').length,
      images: R.blocks.filter((b) => b.kind === 'image').length, flags: R.flags.map((x) => x.kind) };
    try {
      const d = await M.rebuildFromAnalysis('test.pdf', X, R, null);
      for (const b of d.blocks) if (b.type === 'image') b.alt = 'Placeholder description for the test';
      if (!d.blocks.some((b) => b.type === 'heading' && b.level === 1 && b.text.trim()))
        d.blocks.unshift({ id: 'testh1', type: 'heading', style: {}, level: 1, text: d.title || 'Test document' });
      const o = await buildPdf(d);
      const { C } = await auditBytes(o.bytes.slice());
      let s = ''; for (let i = 0; i < o.bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, o.bytes.subarray(i, i + 0x8000));
      out.rebuild = { pages: o.pages, bytes: o.bytes.length, errors: errs(C), b64: btoa(s) };
    } catch (e) { out.rebuild = { errors: ['exception: ' + e.message] }; }
    try {
      const T = await M.prepareTagging('test.pdf', u, X, null);
      for (const b of T.blocks) if (b.role === 'Figure') b.alt = 'Placeholder description for the test';
      if (!T.lang) T.lang = 'en-GB';
      if (!T.blocks.some((b) => b.role === 'H1')) {
        const h = T.blocks.find((b) => /^H[1-6]$/.test(b.role)) || T.blocks.find((b) => b.role === 'P');
        if (h) h.role = 'H1'; else out.noText = true;
      }
      const seen = new Map(); let sharedCells = 0, tableCells = 0;          // a unit in two cells of one table: drawn by one operator
      for (const b of T.blocks) if (b.role === 'Table') b.rows.forEach((r) => r.forEach((c) => { tableCells++; for (const x of c.units) { const k = b.id + ':' + x; if (seen.has(k) && seen.get(k) !== c) sharedCells++; seen.set(k, c); } }));
      const w = await M.writeTagged(T);
      await new Promise((ok) => setTimeout(ok, 30));
      const tp = await pdfjsLib.getDocument({ data: w.bytes.slice(), isEvalSupported: false }).promise; let subLists = 0;
      for (let i = 1; i <= tp.numPages; i++) {
        const walk = (n, up) => { for (const k of n.children || []) if (k.role) { if (k.role === 'L' && up === 'LBody') subLists++; walk(k, k.role); } };
        walk(await (await tp.getPage(i)).getStructTree(), '');
      }
      tp.loadingTask.destroy();
      out.shape = { subLists, sharedCells, tableCells };
      const { A, C } = await auditBytes(w.bytes.slice());
      let s = ''; for (let i = 0; i < w.bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, w.bytes.subarray(i, i + 0x8000));
      let e = errs(C);
      if (out.noText && e.length === 1 && e[0] === 'Document has no H1 heading') { e = []; out.tagExpected = 'blocked as expected: no text to tag as H1'; }
      out.tag = { tags: A.ordered.length, bytes: w.bytes.length, ua: w.conform.ua, errors: e, b64: btoa(s) };
    } catch (e) { out.tag = { errors: ['exception: ' + e.message] }; }
    pdf.loadingTask.destroy();
    return out;
  }, b64);
  if (r.rebuild.b64) writeFileSync(join(outDir, basename(f).replace(/\.pdf$/i, '') + '-rebuilt.pdf'), Buffer.from(r.rebuild.b64, 'base64'));
  if (r.tag.b64) writeFileSync(join(outDir, basename(f).replace(/\.pdf$/i, '') + '-tagged.pdf'), Buffer.from(r.tag.b64, 'base64'));
  const want = EXPECT[basename(f)], got = r.shape || {};
  const off = want ? Object.keys(want).filter((k) => got[k] !== want[k]).map((k) => `${k} ${got[k]}, expected ${want[k]}`) : [];
  if (off.length) r.tag.errors.push(...off);
  const ok = !r.rebuild.errors.length && !r.tag.errors.length;
  if (!ok) failed++;
  const fd = r.found;
  console.log(`${ok ? 'pass' : 'FAIL'}  ${basename(f)}`);
  console.log(`      found    ${fd.pages} pages, ${fd.blocks} blocks (${fd.headings} headings, ${fd.tables} tables, ${fd.images} images)${fd.flags.length ? '; flags: ' + fd.flags.join(', ') : ''}`);
  console.log(`      rebuild  ${r.rebuild.errors.length ? r.rebuild.errors.join('; ') : r.rebuild.pages + ' pages, ' + r.rebuild.bytes + ' bytes, 0 audit errors'}`);
  if (want && !off.length) console.log(`      shape    ${got.subLists} sub-lists inside list items; ${got.tableCells} table cells, none sharing text`);
  console.log(`      tag      ${r.tag.errors.length ? r.tag.errors.join('; ') : r.tagExpected ? r.tag.tags + ' tags, ' + r.tagExpected : r.tag.tags + ' tags, ' + r.tag.bytes + ' bytes, 0 audit errors' + (r.tag.ua ? ', claims PDF/UA' : ', no PDF/UA claim')}`);
}
await browser.close();
if (pageErrors.length) { console.log('page errors:', pageErrors); failed++; }
console.log(`${files.length - failed}/${files.length} files remediated both ways with no audit errors`);
process.exit(failed ? 1 : 0);
