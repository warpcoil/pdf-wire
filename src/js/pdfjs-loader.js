/* PDF.js and pdf-lib are built into this page (VENDOR, written by
   'python build/build.py compile' from vendor/), so PDF Wire needs no CDN
   and works when opened from disk, offline.

   PDF.js is an ES module: it is imported from a blob URL, and its worker is
   started from one. When it asks for a WebAssembly decoder (JPEG 2000,
   JBIG2), the decoder comes from VENDOR.wasm. The app's code waits for
   window.pdfjsReady, which ends with window.pdfjsLib set (or null if PDF.js
   couldn't start). */
function moduleWorkersWork(blobUrl) {
  return new Promise((resolve) => {
    let w;
    try { w = new Worker(blobUrl('postMessage(1)'), { type: 'module' }); } catch (e) { resolve(false); return; }
    const done = (ok) => { clearTimeout(timer); w.terminate(); resolve(ok); };
    const timer = setTimeout(() => done(false), 3000);
    w.onmessage = () => done(true);
    w.onerror = () => done(false);
  });
}

window.pdfjsReady = (async () => {
  const blobUrl = (text) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
  const lib = await import(blobUrl(VENDOR.pdfjs));
  // PDF.js runs in a worker where the browser allows module workers from a
  // blob URL (on a web server). Opened from disk, Chromium doesn't: then the
  // worker's code is loaded into the page and PDF.js runs it on the main
  // thread, as PDF.js 3 always did here.
  // One worker serves every document, and each document is given it. PDF.js
  // only shuts down a worker it made itself, so closing a document never
  // touches it; otherwise opening a document while the last one was still
  // closing failed ("the worker is being destroyed").
  let worker = null;
  if (await moduleWorkersWork(blobUrl)) {
    lib.GlobalWorkerOptions.workerPort = new Worker(blobUrl(VENDOR.pdfjsWorker), { type: 'module' });
    worker = new lib.PDFWorker({ port: lib.GlobalWorkerOptions.workerPort });
  } else {
    globalThis.pdfjsWorker = await import(blobUrl(VENDOR.pdfjsWorker));
  }

  const bytesOf = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  class EmbeddedData {
    async fetch({ kind, filename }) {
      const b64 = kind === 'wasmUrl' && VENDOR.wasm[filename];
      if (!b64) throw new Error(filename + ' is not built into PDF Wire');
      return bytesOf(b64);
    }
  }
  // Every document gets the built-in decoders. PDF.js hands the bytes it
  // is given to its worker, which leaves the caller's copy empty: it gets
  // a copy, so the app can still use its own (tagging in place does).
  const getDocument = (src) => {
    // fontExtraProperties keeps each font's PDF name (e.g. ABCDEF+Inter-Bold)
    // on its object in commonObjs: remediation reads bold and italic from it.
    const opts = { ...src, BinaryDataFactory: EmbeddedData, useWorkerFetch: false, fontExtraProperties: true };
    if (worker && !worker.destroyed && !opts.worker) opts.worker = worker;
    if (opts.data instanceof Uint8Array) opts.data = opts.data.slice();
    else if (opts.data instanceof ArrayBuffer) opts.data = new Uint8Array(opts.data.slice(0));
    return lib.getDocument(opts);
  };
  window.pdfjsLib = Object.freeze({ ...lib, getDocument });
  return window.pdfjsLib;
})().catch((e) => {
  console.error('PDF.js did not start:', e);
  window.pdfjsLib = null;
  return null;
});
