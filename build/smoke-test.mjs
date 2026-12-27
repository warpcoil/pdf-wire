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
  for (const [key, d] of [['links-sample', draft], ['links-long', long]]) {
    const o = await buildPdf(d);
    const { C } = await auditBytes(o.bytes.slice());
    const task = pdfjsLib.getDocument({ data: o.bytes.slice() }), doc = await task.promise, ann = [];
    for (let i = 1; i <= doc.numPages; i++) for (const a of await (await doc.getPage(i)).getAnnotations()) if (a.subtype === 'Link') ann.push({ page: i, url: a.url || a.unsafeUrl || '' });
    await task.destroy();
    let s = ''; for (let i = 0; i < o.bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, o.bytes.subarray(i, i + 0x8000));
    out.push({ key, bytes: o.bytes.length, b64: btoa(s), ann, errors: C.findings.filter((f) => f.severity === 'error').map((f) => f.title) });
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
  const want = r.key === 'links-sample'
    ? urls.length === 3 && urls.includes('mailto:library@riverside.example') && urls.includes('https://riverside.example/visit/access') && urls.includes('https://riverside.example/local-history')
    : urls.length >= 2 && pages.size === urls.length && urls.every((u) => u === 'https://riverside.example/long');
  if (!want) r.errors.push('unexpected link annotations: ' + JSON.stringify(r.ann));
  if (r.errors.length) failed++;
  console.log(`${r.errors.length ? 'FAIL' : 'pass'}  ${r.key.padEnd(15)} ${String(r.bytes).padStart(7)} bytes  ${r.errors.length ? r.errors.join('; ') : r.ann.length + ' link annotations on ' + pages.size + ' page(s)'}`);
}
if (pageErrors.length) { console.log('page errors:', pageErrors); failed++; }
const fontsReady = await (async () => { const b = await chromium.launch(); const p = await b.newPage();
  await p.route(/counter\.warp\.co\.il/, (r) => r.abort()); await p.goto(pathToFileURL(html).href);
  const ok = await p.evaluate(async () => { const want = ['400 14px Inter', '600 14px Inter', '500 12px "JetBrains Mono"']; for (const f of want) await document.fonts.load(f); return want.every((f) => document.fonts.check(f)) && [...document.fonts].filter((f) => f.status === 'loaded').length >= 2; });
  await b.close(); return ok; })();
if (!fontsReady) { console.log('FAIL  the built-in interface fonts did not load'); failed++; }
if (external.length) { console.log('FAIL  requests to other sites:', [...new Set(external)]); failed++; }
const families = results.filter((r) => r.errors.length === 0).length;
console.log(`${families}/${results.length} font families exported and passed the audit` + (failed ? '' : '; interface fonts built in, nothing loaded from other sites'));
process.exit(failed ? 1 : 0);
