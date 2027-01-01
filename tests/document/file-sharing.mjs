import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const code = (await readFile(new URL("../../src/viewer/sharing/qr/index.js", import.meta.url), "utf8"))
  .replace(/^import .*;\n/gm, "");
const settle = () => new Promise(resolve => setImmediate(resolve));

async function setup({ source = "file:///synthetic/Example%20PDF.pdf", canShare = true,
  read = async () => new Uint8Array([37, 80, 68, 70]), failShare = null, qrError = false } = {}) {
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
    replaceChildren() { this.innerHTML = ""; }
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
  const context = vm.createContext({
    URL: TestURL, URLSearchParams, File, window: { location: { search: "?url=" + encodeURIComponent(source) } },
    document: { querySelector: get, body: { append() {} }, createElement: () => new Node() },
    pdfDocumentSessionReady: Promise.resolve({ document: { getData: read } }),
    navigator: {
      canShare: () => canShare,
      share: async data => { calls.push(["share", data.files[0]]); if (failShare) throw failShare; },
      clipboard: { writeText: async url => calls.push(["copy", url]) },
    },
    encodeQR: url => { if (qrError) throw new Error("too long"); return "<svg>" + url + "</svg>"; },
    fetch: () => assert.fail("Sharing must not fetch or upload a PDF"),
    setTimeout: fn => fn(),
  });
  vm.runInContext(code, context);
  await settle();
  const open = () => get("#qr-file-url").fire("click");
  return { get, calls, open };
}

test("local PDF shows no URL or QR and saves the rendered document bytes without upload", async () => {
  const { get, calls, open } = await setup({ canShare: false });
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

test("native sharing only happens on explicit click and failures remain retryable", async () => {
  const { get, calls, open } = await setup({ failShare: new Error("unavailable") });
  await open();
  assert.deepEqual(calls, []);
  await get("#qr-file-share").fire("click");
  assert.equal(calls[0][0], "share");
  assert.equal(get("#qr-file-url-dialog").open, true);
  assert.match(get("#qr-file-url-status").textContent, /Try again/);
  assert.equal(get("#qr-file-share").disabled, false);
  assert.equal(get("#qr-file-save").hidden, false);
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
