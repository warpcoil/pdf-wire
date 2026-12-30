// PDF Wire keyboard and screen reader regression test.
//
// Checks what a VoiceOver review (Safari, December 2026) found and fixed: the Check and
// Remediate tabs don't open a file dialog with nothing open, file pickers are plain buttons,
// error messages are only referenced while they show, the tag lists and page tags are one
// Tab stop each with arrow keys inside, the Show checkboxes have clean names, and the
// Remediate dialog starts on its summary.
//
//   cd build && node a11y-test.mjs [index.html] [--webkit]
//
// Chromium by default; --webkit adds WebKit (Safari's engine), where Tab skips buttons
// unless Option is held, as in Safari.

import { webkit, chromium } from "playwright";
import { readFileSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const html = resolve(args.find((a) => !a.startsWith("--")) || join(here, "..", "index.html"));
const engines = args.includes("--webkit") ? [webkit, chromium] : [chromium];
const srv = createServer((q, s) => { s.writeHead(200, { "content-type": "text/html; charset=utf-8" }); s.end(readFileSync(html)); });
await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
const URL = "http://127.0.0.1:" + srv.address().port + "/";
async function open(b) {
  const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  await p.route(/counter\.warp\.co\.il/, (r) => r.abort());
  await p.goto(URL); await p.waitForFunction(() => window.__app && window.pdfjsLib, null, { timeout: 30000 });
  return p;
}
let fails = 0;
const ok = (c, m) => { console.log((c ? "  ok   " : "  FAIL ") + m); if (!c) fails++; };
for (const type of engines) {
  console.log(type.name());
  const b = await type.launch();
  let p = await open(b);
  let chooser = false; p.on("filechooser", () => { chooser = true; });

  // Check tab with nothing open: home card, no file dialog
  await p.click("#modeCheck"); await p.waitForTimeout(300);
  ok(!chooser, "Check tab with nothing open opens no file dialog");
  ok(await p.evaluate(() => document.activeElement.dataset.file === "homeOpen" && document.body.dataset.mode === "home"), "…and focuses the home card's Open a PDF button");
  ok(/Choose a PDF to check/.test(await p.evaluate(() => document.body.innerText)), "…and announces it");
  await p.click("#modeRemediate"); await p.waitForTimeout(300);
  ok(!chooser && await p.evaluate(() => document.activeElement.dataset.file === "homeRemediate"), "Remediate tab with nothing open focuses Choose a PDF");

  // File buttons: real buttons, pickers out of the tab order, click opens the picker
  ok(await p.evaluate(() => [...document.querySelectorAll('input[type=file]')].every((i) => i.hidden)), "every file input is hidden");
  for (const id of ["homeOpen", "homeRemediate", "fileInput"]) {
    const [fc] = await Promise.all([p.waitForEvent("filechooser", { timeout: 3000 }).catch(() => null), p.click(`[data-file="${id}"]`)]);
    ok(!!fc, `button for #${id} opens the file picker`);
  }
  const names = await p.evaluate(() => [...document.querySelectorAll("[data-file]")].map((x) => x.getAttribute("aria-label")));
  ok(names.join("|") === "Open a PDF or a .pwj draft|Choose a PDF to remediate|Open a PDF or a .pwj draft", "file buttons keep their names: " + names.join(", "));

  // New document dialog: error only referenced while shown
  await p.click("#homeNew");
  ok(await p.getAttribute("#dTitle", "aria-describedby") === "dTitleHelp", "title field describes only the help text on open");
  await p.fill("#dTitle", ""); await p.press("#dTitle", "Enter");
  ok(await p.getAttribute("#dTitle", "aria-describedby") === "dTitleErr dTitleHelp" && await p.isVisible("#dTitleErr"), "empty title: error shown and referenced first");
  await p.keyboard.press("Escape"); await p.click("#homeNew");
  ok(await p.getAttribute("#dTitle", "aria-describedby") === "dTitleHelp", "reopened: error no longer referenced");
  await p.keyboard.press("Escape");

  // Check the sample: tab stops, arrows, ✓
  await p.click("#homeSample"); await p.waitForSelector("#checker .finding", { timeout: 30000 });
  const startId = await p.evaluate(() => { const r = [...document.querySelectorAll("button")].find((x) => /Accessibility report/.test(x.textContent)); r.focus(); return !!r; });
  let tabs = 0, firstFinding = 0, seen = [];
  for (; tabs < 80; tabs++) {
    await p.keyboard.press(type.name() === "webkit" ? "Alt+Tab" : "Tab");
    const d = await p.evaluate(() => { const a = document.activeElement; return { f: a.classList.contains("finding"), t: (a.getAttribute("aria-label") || a.textContent).trim().slice(0, 30) }; });
    seen.push(d.t);
    if (d.f) { firstFinding = tabs + 1; break; }
  }
  ok(startId && firstFinding > 0 && firstFinding <= 15, `Tabs from Accessibility report to the first error: ${firstFinding} (was about 45)`);
  if (!(firstFinding > 0 && firstFinding <= 15)) console.log("       " + seen.join(" | "));
  await p.focus("#tree .row");
  await p.keyboard.press("ArrowDown"); await p.keyboard.press("ArrowDown");
  const t = await p.evaluate(() => document.activeElement.textContent.trim().slice(0, 30));
  ok(/^P/.test(t) || /^H1/.test(t), "ArrowDown moves through the tag list: " + t);
  await p.keyboard.press("End");
  ok(/Link/.test(await p.evaluate(() => document.activeElement.textContent)), "End goes to the last tag on the page");
  await p.keyboard.press("Enter"); await p.waitForTimeout(300);
  ok(await p.evaluate(() => { const a = document.activeElement; return a.tabIndex === 0 && a.getAttribute("aria-current") === "true"; }), "selected tag is the list's Tab stop");
  const ovStops = await p.evaluate(() => [...document.querySelectorAll("#overlay .ov")].filter((x) => x.tabIndex === 0).length);
  ok(ovStops === 1, "page boxes: one Tab stop (" + ovStops + ")");
  const snap = await p.accessibility.snapshot();
  const cb = []; (function w(n) { if (!n) return; if (n.role === "checkbox") cb.push(n.name); (n.children || []).forEach(w); })(snap);
  ok(cb.includes("Tags") && !cb.some((n) => n.includes("✓")), "Show checkboxes have no ✓ in their names: " + cb.slice(0, 3).join(", "));

  // Check & export: focus lands on Download PDF, which carries the result
  p = await open(b);
  await p.click("#homeNew"); await p.fill("#dTitle", "Export test"); await p.press("#dTitle", "Enter"); await p.waitForTimeout(500);
  await p.click("#exportBtn"); await p.waitForSelector("#exportFoot .btn.primary", { timeout: 30000 });
  const dl = await p.evaluate(() => { const a = document.activeElement, d = document.getElementById(a.getAttribute("aria-describedby") || "-"); return a.textContent.trim() + " | " + (d ? d.textContent.trim().slice(0, 40) : "no description"); });
  ok(/^Download PDF \| Ready: export-test\.pdf/.test(dl), "export dialog: Download PDF is focused and described by the result: " + dl);

  // Remediate the untagged sample: focus on What was found; alt text field
  p = await open(b);
  await p.click("#homeRemSample"); await p.waitForSelector("#remFound", { timeout: 30000 }); await p.waitForTimeout(200);
  ok(await p.evaluate(() => document.activeElement.id === "remFound"), "Remediate dialog starts on What was found");
  const outline = await p.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
  ok(outline === "none", "…without a focus ring on the heading");
  await p.click("#remFoot .btn.primary"); await p.waitForSelector("#altText", { timeout: 30000 });
  ok(await p.getAttribute("#altText", "aria-describedby") === "altHelp", "image dialog: error not referenced on open");
  await p.click("#altFoot .btn.primary");
  ok(await p.getAttribute("#altText", "aria-describedby") === "altErr altHelp", "image dialog: empty save references the error");
  await b.close();
}
srv.close();
console.log(fails ? fails + " FAILED" : "all keyboard and screen reader checks passed");
process.exit(fails ? 1 : 0);
