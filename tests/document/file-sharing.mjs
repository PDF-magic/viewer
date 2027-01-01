import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const code = (await readFile(new URL("../../src/viewer/sharing/qr/index.js", import.meta.url), "utf8"))
  .replace(/^import .*;\n/gm, "");
const settle = () => new Promise(resolve => setImmediate(resolve));

async function setup({ source = "file:///synthetic/Example%20PDF.pdf", host = true,
  read = async () => new Uint8Array([37, 80, 68, 70]), failShare = false, qrError = false, finishGate } = {}) {
  const calls = [];
  class Node {
    hidden = false;
    open = false;
    disabled = false;
    textContent = "";
    innerHTML = "";
    listeners = {};
    addEventListener(type, fn) { this.listeners[type] = fn; }
    querySelector() { return this; }
    setAttribute() {}
    replaceChildren() { this.innerHTML = ""; this.value = ""; }
    append(option) { this.value ||= option.value; }
    showModal() { this.open = true; }
    close() { this.open = false; }
    focus() {}
    remove() {}
    click() { calls.push(["save", this.download]); }
    async fire(type, event = {}) { await this.listeners[type](event); await settle(); }
  }
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, new Node());
    return nodes.get(id);
  };
  class TestURL extends URL {
    static createObjectURL(file) { calls.push(["blob", file]); return "blob:test"; }
    static revokeObjectURL() {}
  }
  const url = "http://192.168.1.10:8123/" + "A".repeat(43);
  let port;
  const mockChrome = host ? { runtime: { connectNative() {
    let message, disconnect;
    port = {
      onMessage: { addListener(fn) { message = fn; } },
      onDisconnect: { addListener(fn) { disconnect = fn; } },
      disconnect() { calls.push(["disconnect"]); disconnect(); },
      postMessage(request) {
        calls.push([request.action, request]);
        queueMicrotask(() => {
          const response = request.action === "share-pdf-interfaces"
            ? { ok: true, interfaces: [{ name: "Wi-Fi", address: "192.168.1.10" }] }
            : request.action === "share-pdf-finish"
              ? { ok: !failShare, url, expiresIn: 120 } : { ok: true };
          if (request.action === "share-pdf-finish" && finishGate) {
            void finishGate.then(() => message(response));
          } else {
            message(response);
          }
        });
      },
      complete(state) { message({ ok: true, type: "share-pdf-ended", state }); },
    };
    return port;
  } } } : undefined;
  const context = vm.createContext({
    URL: TestURL, URLSearchParams, File, btoa, chrome: mockChrome, window: { addEventListener() {}, location: { search: "?url=" + encodeURIComponent(source) } },
    document: { querySelector: get, body: { append() {} }, createElement: () => new Node() },
    pdfDocumentSessionReady: Promise.resolve({ document: { getData: read } }),
    navigator: {
      share: () => assert.fail("Local QR must not invoke the OS share sheet"),
      clipboard: { writeText: async url => calls.push(["copy", url]) },
    },
    encodeQR: url => { if (qrError) throw new Error("too long"); return "<svg>" + url + "</svg>"; },
    fetch: () => assert.fail("Sharing must not fetch or upload a PDF"),
    setTimeout: fn => fn(),
  });
  vm.runInContext(code, context);
  await settle();
  const open = () => get("#qr-file-url").fire("click");
  return { get, calls, open, url, complete: state => port.complete(state) };
}

test("local PDF shows no URL or QR and saves the rendered document bytes without upload", async () => {
  const { get, calls, open } = await setup({ host: false });
  await open();
  assert.equal(get("#qr-file-url-graphic").hidden, true);
  assert.equal(get("#qr-file-url-text").hidden, true);
  assert.equal(get("#qr-file-share").hidden, true);
  assert.equal(get("#qr-file-save").hidden, false);
  await get("#qr-file-save").fire("click");
  assert.equal(get("#qr-file-url-dialog").open, false);
  assert.equal(calls[0][0], "blob");
  assert.equal(calls[0][1].name, "Example PDF.pdf");
  assert.equal(calls[0][1].type, "application/pdf");
  assert.deepEqual(new Uint8Array(await calls[0][1].arrayBuffer()), new Uint8Array([37, 80, 68, 70]));
  assert.deepEqual(calls[1], ["save", "Example PDF.pdf"]);
});

test("local QR sends bytes only after explicit click, then closes after one download", async () => {
  const { get, calls, open, url, complete } = await setup();
  await open();
  assert.deepEqual(calls.map(call => call[0]), ["share-pdf-interfaces", "disconnect"]);
  assert.equal(get("#qr-file-url-graphic").hidden, true);
  assert.equal(get("#qr-file-network").value, "192.168.1.10");
  await get("#qr-file-share").fire("click");
  assert.deepEqual(calls.map(call => call[0]), ["share-pdf-interfaces", "disconnect",
    "share-pdf-start", "share-pdf-chunk", "share-pdf-finish"]);
  assert.equal(calls[2][1].address, "192.168.1.10");
  assert.equal(calls[3][1].data, "JVBERg==");
  assert.equal(get("#qr-file-url-graphic").hidden, false);
  assert.equal(get("#qr-file-url-text").textContent, url);
  await get("#qr-file-copy").fire("click");
  assert.deepEqual(calls.at(-1), ["copy", url]);
  complete("downloaded");
  assert.equal(get("#qr-file-url-graphic").hidden, true);
  assert.match(get("#qr-file-url-status").textContent, /used/);
});

test("QR reserves no box before or during generation, and expiry removes it again", async () => {
  // The actual viewer markup starts hidden and the actual stylesheet reserves
  // square geometry only while visible; global hidden styling removes all
  // display boxes, including the grid child, until successful rendering.
  const markup = await readFile(new URL("../../src/viewer.html", import.meta.url), "utf8");
  const baseCss = await readFile(new URL("../../src/viewer/viewer.css", import.meta.url), "utf8");
  const qrCss = await readFile(new URL("../../src/viewer/sharing/qr/index.css", import.meta.url), "utf8");
  assert.match(markup, /<div id="qr-file-url-graphic"[^>]*\bhidden><\/div>/);
  assert.match(baseCss, /\[hidden\]\s*\{\s*display:\s*none\s*!important;/);
  assert.match(qrCss, /\.qr-file-url-graphic:not\(\[hidden\]\)\s*\{[^}]*aspect-ratio:\s*1;/s);
  assert.doesNotMatch(qrCss, /\.qr-file-url-graphic\s*\{/);
  let release;
  const finishGate = new Promise(resolve => { release = resolve; });
  const { get, open, calls, complete, url } = await setup({ finishGate });
  await open();
  const graphic = get("#qr-file-url-graphic");
  assert.equal(graphic.hidden, true);
  assert.equal(graphic.innerHTML, "");
  assert.equal(get("#qr-file-url-text").hidden, true);
  assert.equal(get("#qr-file-copy").hidden, true);
  assert.equal(get("#qr-file-cancel").hidden, true);
  assert.equal(get("#qr-file-share").disabled, false);
  const start = get("#qr-file-share").fire("click");
  await settle();
  await settle();
  assert.equal(graphic.hidden, true);
  assert.equal(graphic.innerHTML, "");
  assert.equal(get("#qr-file-url-text").hidden, true);
  assert.equal(get("#qr-file-share").disabled, true);
  assert.equal(get("#qr-file-network").disabled, true);
  assert.equal(get("#qr-file-cancel").hidden, false);
  assert.match(get("#qr-file-url-status").textContent, /Preparing a local transfer/);
  // Even another direct invocation cannot issue a second native upload.
  await get("#qr-file-share").fire("click");
  assert.equal(calls.filter(call => call[0] === "share-pdf-start").length, 1);
  release();
  await start;
  assert.equal(graphic.hidden, false);
  assert.match(graphic.innerHTML, /<svg>/);
  assert.equal(get("#qr-file-url-text").textContent, url);
  complete("ended");
  assert.equal(graphic.hidden, true);
  assert.equal(graphic.innerHTML, "");
  assert.equal(get("#qr-file-url-text").hidden, true);
  assert.equal(get("#qr-file-copy").hidden, true);
  assert.equal(get("#qr-file-share").disabled, false);
  assert.match(get("#qr-file-url-status").textContent, /sharing ended/);
});

test("cancel during generation rejects a stale QR without starting another transfer", async () => {
  let release;
  const finishGate = new Promise(resolve => { release = resolve; });
  const { get, open, calls } = await setup({ finishGate });
  await open();
  const start = get("#qr-file-share").fire("click");
  await settle();
  await settle();
  await get("#qr-file-cancel").fire("click");
  release();
  await start;
  assert.equal(get("#qr-file-url-graphic").hidden, true);
  assert.equal(get("#qr-file-url-graphic").innerHTML, "");
  assert.equal(get("#qr-file-url-text").hidden, true);
  assert.equal(get("#qr-file-copy").hidden, true);
  assert.equal(get("#qr-file-share").disabled, false);
  assert.equal(calls.filter(call => call[0] === "share-pdf-start").length, 1);
  assert.match(get("#qr-file-url-status").textContent, /sharing stopped/);
});

test("failed transfer is retryable and closing cancels successful native share", async () => {
  const failed = await setup({ failShare: true });
  await failed.open();
  await failed.get("#qr-file-share").fire("click");
  assert.equal(failed.get("#qr-file-url-graphic").hidden, true);
  assert.equal(failed.get("#qr-file-share").disabled, false);
  assert.equal(failed.calls.at(-1)[0], "disconnect");
  const success = await setup();
  await success.open();
  await success.get("#qr-file-share").fire("click");
  await success.get("#qr-file-cancel").fire("click");
  assert.equal(success.get("#qr-file-url-graphic").hidden, true);
  assert.equal(success.calls.at(-1)[0], "disconnect");
  assert.equal(success.get("#qr-file-share").disabled, false);
});

test("cancel blocks late PDF completion and reopening starts a fresh preparation", async () => {
  let resolve;
  const pending = new Promise(r => { resolve = r; });
  const { get, calls, open } = await setup({ read: () => pending });
  await open();
  await get("#qr-file-url-dialog").fire("cancel", { preventDefault() {} });
  resolve(new Uint8Array([37, 80, 68, 70]));
  await settle();
  assert.equal(get("#qr-file-url-dialog").open, false);
  assert.equal(get("#qr-file-save").hidden, true);
  assert.deepEqual(calls, []);
  await open();
  assert.equal(get("#qr-file-save").hidden, false);
});

test("PDF preparation failure has an explicit retry without reopening the dialog", async () => {
  let count = 0;
  const { get, open } = await setup({ read: async () => {
    if (++count === 1) throw new Error("not ready");
    return new Uint8Array([37, 80, 68, 70]);
  } });
  await open();
  assert.equal(get("#qr-file-retry").hidden, false);
  await get("#qr-file-retry").fire("click");
  assert.equal(get("#qr-file-save").hidden, false);
  assert.equal(get("#qr-file-retry").hidden, true);
});

test("remote address retains QR and copy link; encoding errors leave no empty graphic", async () => {
  const source = "https://example.test/synthetic.pdf";
  for (const qrError of [false, true]) {
    const { get, calls, open } = await setup({ source, qrError, read: () => assert.fail("Remote QR must not read file bytes") });
    await open();
    assert.equal(get("#qr-file-url-graphic").hidden, qrError);
    assert.equal(get("#qr-file-url-text").textContent, source);
    assert.equal(get("#qr-file-share").hidden, true);
    await get("#qr-file-copy").fire("click");
    assert.deepEqual(calls, [["copy", source]]);
  }
});
