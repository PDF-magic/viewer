import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { recentJobs } from "../../src/viewer/enhancement/jobs.js";
import { enhancementWorker } from "../fixtures/enhancement-worker.mjs";

const source = "file:///Users/Private/My%20Book.pdf";
const bytes = Buffer.from("%PDF-1.7\nsynthetic");
function fixture(entries = {}) {
  const nativeMessages = [];
  const native = [];
  const worker = enhancementWorker({
    connectNative() {
      const messages = [];
      const disconnects = [];
      const port = {
        onMessage: { addListener(fn) { messages.push(fn); } },
        onDisconnect: { addListener(fn) { disconnects.push(fn); } },
        postMessage(message) { nativeMessages.push(message); },
        disconnect() { port.closed = true; },
        deliver(message) { for (const fn of messages) fn(message); },
      };
      native.push(port);
      return port;
    },
  }, entries);
  const client = worker.connect({ name: "pdf-magic-enhancement" });
  const messages = [];
  client.onMessage.addListener(message => messages.push(message));
  function begin(url = source) {
    client.postMessage({ action: "enhance-pdf-start", sourceUrl: url, referenceUrl: url, byteLength: bytes.length, enhancementMode: "light" });
    client.postMessage({ action: "enhance-pdf-chunk", data: bytes.toString("base64") });
  }
  return { worker, client, messages, native, nativeMessages, begin };
}

test("closing the viewer after handoff keeps a local job alive and exposes popup controls and result", async () => {
  const { worker, client, messages, native, nativeMessages, begin } = fixture();
  begin();
  assert.equal(native.length, 0);
  client.postMessage({ action: "enhance-pdf-finish" });
  assert.ok(messages.some(message => message.type === "enhancement-accepted"));
  client.disconnect();
  assert.equal(native[0].closed, undefined);
  assert.equal(nativeMessages[0].action, "enhance-pdf");
  native[0].deliver({ type: "progress", stage: "review", completed: 6, total: 104 });
  native[0].deliver({ type: "enhancement-control", state: "ready" });
  await setImmediate();
  const [active] = recentJobs(worker.entries);
  assert.equal(active.name, "My Book.pdf");
  assert.equal(active.active, true);
  assert.equal(active.completed, 6);
  assert.equal(active.total, 104);
  assert.doesNotMatch(JSON.stringify(worker.entries), /Users|Private/);
  assert.equal(await worker.control({ type: "pdf-magic:enhancement-control", id: active.id, action: "pause" }), true);
  assert.equal(nativeMessages.at(-1).action, "enhance-pdf-pause");
  native[0].deliver({ type: "enhancement-control", state: "paused" });
  await setImmediate();
  assert.equal(recentJobs(worker.entries)[0].stage, "paused");
  assert.equal(await worker.control({ type: "pdf-magic:enhancement-control", id: active.id, action: "resume" }), true);
  assert.equal(nativeMessages.at(-1).action, "enhance-pdf-resume");
  native[0].deliver({ type: "enhancement-control", state: "resumed" });
  native[0].deliver({ ok: true, outputUrl: "file:///tmp/enhanced.pdf" });
  await setImmediate();
  const [finished] = recentJobs(worker.entries);
  assert.equal(finished.stage, "save-needed");
  assert.equal(finished.active, false);
  assert.equal(finished.outputUrl, "file:///tmp/enhanced.pdf");
  assert.equal(native[0].closed, true);
  assert.equal(worker.intervals.size, 0);
});

test("denied local source still falls back to acknowledged bytes after the viewer closes", async () => {
  const { worker, client, native, nativeMessages, begin } = fixture();
  begin();
  client.postMessage({ action: "enhance-pdf-finish" });
  client.disconnect();
  native[0].deliver({ ok: false, error: "[Errno 1] Operation not permitted" });
  await setImmediate();
  assert.equal(native[0].closed, true);
  assert.equal(native[1].closed, undefined);
  assert.equal(nativeMessages.at(-1).action, "enhance-pdf-start");
  native[1].deliver({ ok: true });
  await setImmediate();
  assert.equal(nativeMessages.at(-1).action, "enhance-pdf-chunk");
  assert.deepEqual(Buffer.from(nativeMessages.at(-1).data, "base64"), bytes);
  native[1].deliver({ ok: true });
  await setImmediate();
  assert.equal(nativeMessages.at(-1).action, "enhance-pdf-finish");
  native[1].deliver({ ok: true, outputUrl: "file:///tmp/enhanced.pdf" });
  await setImmediate();
  assert.equal(recentJobs(worker.entries)[0].stage, "save-needed");
});

test("remote upload continues with native backpressure after the viewer closes", async () => {
  const { worker, client, native, nativeMessages, begin } = fixture();
  begin("https://example.test/private.pdf?secret=1");
  client.postMessage({ action: "enhance-pdf-finish" });
  client.disconnect();
  assert.equal(nativeMessages.length, 1);
  assert.equal(nativeMessages[0].action, "enhance-pdf-start");
  native[0].deliver({ ok: true });
  await setImmediate();
  assert.equal(nativeMessages.length, 2);
  assert.equal(nativeMessages[1].action, "enhance-pdf-chunk");
  assert.deepEqual(Buffer.from(nativeMessages[1].data, "base64"), bytes);
  native[0].deliver({ ok: true });
  await setImmediate();
  assert.equal(nativeMessages[2].action, "enhance-pdf-finish");
  native[0].deliver({ ok: true, outputUrl: "file:///tmp/enhanced.pdf" });
  await setImmediate();
  const [job] = recentJobs(worker.entries);
  assert.equal(job.stage, "complete");
  assert.equal(job.name, "PDF enhancement");
  assert.doesNotMatch(JSON.stringify(worker.entries), /example.test|secret/);
});

test("closing before handoff records interruption, never starts partial work", async () => {
  const { worker, client, native, begin } = fixture();
  begin();
  client.disconnect();
  await setImmediate();
  assert.equal(native.length, 0);
  assert.equal(recentJobs(worker.entries)[0].stage, "failed");
  assert.equal(worker.intervals.size, 0);
});

test("restart explicitly marks orphaned work interrupted without replaying it", async () => {
  const key = "pdf-magic-enhancement-job:orphan";
  const { worker, native } = fixture({ [key]: { name: "Old", stage: "review", updated: Date.now() } });
  await setImmediate();
  assert.equal(worker.entries[key].stage, "failed");
  assert.match(worker.entries[key].error, /interrupted/);
  assert.equal(native.length, 0);
});

test("recent jobs do not represent stale or unknown work as active", () => {
  const now = 700_000;
  const [active, stale] = recentJobs({
    unrelated: {name: "ignore", stage: "ocr", updated: now},
    "pdf-magic-enhancement-job:1": {name: "First", stage: "review", updated: now},
    "pdf-magic-enhancement-job:2": {name: "Old", stage: "review", updated: 0},
    "pdf-magic-enhancement-job:3": {name: "Unknown", stage: "unrecognized", updated: now},
  }, now);
  assert.equal(active.active, true);
  assert.equal(stale.active, false);
  assert.equal(stale.label, "Status unavailable");
});

test("toolbar popup can open or save a completed result independently of the original tab", async () => {
  const code = readFileSync(new URL("../../src/popup/enhancement.js", import.meta.url), "utf8")
    .replace(/^import .*;$/m, "");
  const entries = {
    "pdf-magic-enhancement-job:completed": {
      name: "My Book.pdf", stage: "save-needed", updated: Date.now(), outputUrl: "file:///tmp/Enhanced%20Book.pdf",
    },
  };
  function element() {
    return { children: [], handlers: {},
      append(...nodes) { this.children.push(...nodes); },
      replaceChildren(...nodes) { this.children = nodes; },
      addEventListener(event, callback) { this.handlers[event] = callback; },
      click() { return this.handlers.click({ target: this }); },
      closest(selector) { return selector === "button" && this.type === "button" ? this : null; },
    };
  }
  const elements = new Map(["status", "active", "recent", "open"].map(id => ["#" + id, element()]));
  const opened = [];
  const saved = [];
  const context = {
    recentJobs, URL,
    document: { querySelector: selector => elements.get(selector), createElement: element },
    chrome: {
      storage: { session: { get: async () => entries }, onChanged: { addListener() {} } },
      runtime: { getManifest: () => ({ background: { service_worker: "background.js" } }),
        getURL: path => "chrome-extension://viewer/" + path },
      tabs: { query: async () => [], create: async destination => opened.push({ ...destination }) },
      downloads: { download: async options => saved.push({ ...options }) },
    },
  };
  await vm.runInNewContext("(async () => {" + code + "})()", context);
  await setImmediate();
  const buttons = elements.get("#recent").children[0].children.filter(node => node.type === "button");
  assert.deepEqual(buttons.map(node => node.textContent), ["Open enhanced PDF", "Save a copy…"]);
  const row = elements.get("#recent").children[0];
  await row.handlers.click({ target: row.children[0] });
  await row.handlers.click({ target: buttons[1] });
  await buttons[1].handlers.click();
  assert.deepEqual(opened, [{ url: "chrome-extension://viewer/viewer.html?url=file%3A%2F%2F%2Ftmp%2FEnhanced%2520Book.pdf" }]);
  assert.deepEqual(saved, [{ url: "file:///tmp/Enhanced%20Book.pdf", filename: "Enhanced Book.pdf", saveAs: true }]);
});

test("an invalid output cannot become an external URL in the popup or a successful job", async () => {
  const { worker, client, native, begin } = fixture();
  begin();
  client.postMessage({ action: "enhance-pdf-finish" });
  client.disconnect();
  native[0].deliver({ ok: true, outputUrl: "https://example.test/attacker.pdf" });
  await setImmediate();
  const [job] = recentJobs(worker.entries);
  assert.equal(job.stage, "failed");
  assert.equal(job.outputUrl, undefined);
});

test("a second finish message or post-start failure cannot replay the native job", async () => {
  const { worker, client, native, begin } = fixture();
  begin();
  client.postMessage({ action: "enhance-pdf-finish" });
  client.postMessage({ action: "enhance-pdf-finish" });
  native[0].deliver({ type: "progress", stage: "review", completed: 1, total: 3 });
  native[0].deliver({ ok: false, error: "[Errno 13] Permission denied" });
  client.disconnect();
  await setImmediate();
  assert.equal(native.length, 1);
  assert.equal(recentJobs(worker.entries)[0].stage, "failed");
  assert.equal(worker.intervals.size, 0);
});

test("web content cannot start an enhancement worker job", async () => {
  const worker = enhancementWorker({ connectNative() { assert.fail("Unexpected native job"); } });
  const client = worker.connect({ name: "pdf-magic-enhancement" }, "https://example.test/viewer.html");
  assert.throws(() => client.postMessage({ action: "enhance-pdf-start" }), /disconnected/);
  await setImmediate();
  assert.deepEqual(worker.entries, {});
  assert.equal(worker.intervals.size, 0);
});
