import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const code = await readFile(new URL("../../src/content/chatgpt-summary.js", import.meta.url), "utf8");
const prompt = "Summarize the attached PDF.\n\nSource URL: https://example.com/sample.pdf";
const requestId = "12345678-1234-1234-1234-123456789abc";
const storageKey = "pdf-viewer-chatgpt-summary:" + requestId;

function setup({
  background = false, hydrateDuringUpload = false, attachmentRequired = true,
  failAttachment = false, throwOnMessage = null,
} = {}) {
  const observers = new Set();
  const listeners = new Map();
  const calls = [];
  const uploads = [];
  const state = { progress: true, chip: false, chipFilename: "", submitted: 0, sentPrompt: "" };
  const notify = () => {
    for (const observer of [...observers]) observer.callback();
  };
  class MockObserver {
    constructor(callback) { this.callback = callback; }
    observe() { observers.add(this); }
    disconnect() { observers.delete(this); }
  }
  class MockTextarea {
    constructor() { this.value = ""; this.isConnected = true; this.disabled = false; this.readOnly = false; }
    focus() {}
    getClientRects() { return background ? [] : [{}]; }
    dispatchEvent() { notify(); }
  }
  let composer = new MockTextarea();
  class MockTransfer {
    constructor() {
      const files = [];
      this.items = { add(file) { files.push(file); } };
      this.files = files;
    }
  }
  class MockFile {
    constructor(chunks, name) { this.chunks = chunks; this.name = name; }
  }
  const input = {
    accept: ".pdf", disabled: false, files: [],
    dispatchEvent(event) {
      assert.equal(event.type, "change");
      if (failAttachment) throw new Error("Attachment failed");
      uploads.push(this.files[0]);
      state.chip = true;
      state.chipFilename = this.files[0].name;
      if (hydrateDuringUpload) {
        composer.isConnected = false;
        composer = new MockTextarea();
      }
      notify();
    },
  };
  const button = {
    disabled: false, isConnected: true,
    getAttribute(name) { return name === "aria-label" ? "Send message" : null; },
    getClientRects() { return background ? [] : [{}]; },
    click() {
      state.submitted++;
      state.sentPrompt = composer.value;
      location.href = "https://chatgpt.com/c/" + requestId;
      location.pathname = "/c/" + requestId;
      location.hash = "";
      notify();
    },
  };
  const location = {
    href: "https://chatgpt.com/#pdf-viewer-summary=" + requestId,
    pathname: "/", search: "", hash: "#pdf-viewer-summary=" + requestId,
  };
  const window = {
    location, history: { state: null, replaceState() { location.hash = ""; } },
    getSelection() { return null; },
    addEventListener(name, fn) { listeners.set("window-" + name, fn); },
    removeEventListener(name) { listeners.delete("window-" + name); },
    setTimeout(fn, ms) {
      const timer = setTimeout(fn, ms);
      if (ms === 12000) timer.unref();
      return timer;
    },
    clearTimeout,
  };
  const statusElements = new Map();
  const document = {
    body: { appendChild(element) { statusElements.set(element.id, element); } },
    getElementById(id) { return statusElements.get(id) || null; },
    createElement() {
      return { style: {}, setAttribute() {}, remove() { statusElements.delete(this.id); } };
    },
    visibilityState: background ? "hidden" : "visible",
    hasFocus: () => !background,
    querySelector(selector) {
      if (selector === "#prompt-textarea") return composer;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'input[type="file"]') return [input];
      if (selector === "button") return [button];
      if (selector.includes("data-testid")) {
        return state.chip ? [{
          textContent: state.chipFilename,
          getAttribute() { return null; },
        }] : [];
      }
      return [];
    },
    addEventListener(name, fn) { listeners.set("document-" + name, fn); },
    removeEventListener(name) { listeners.delete("document-" + name); },
  };
  const chrome = {
    storage: { local: {
      async get(key) { return { [key]: { prompt, attachmentRequired, conversationKey: null } }; },
      async remove(key) { calls.push(["remove", key]); },
      async set(value) { calls.push(["store", value]); },
    } },
    runtime: {
      connect(options) {
        const handlers = new Map();
        let disconnected = false;
        const port = {
          name: options.name,
          onMessage: { addListener(fn) { handlers.set("message", fn); } },
          onDisconnect: { addListener(fn) { handlers.set("disconnect", fn); } },
          postMessage(message) {
            if (disconnected || message.type === throwOnMessage) {
              throw new Error("Attempting to use a disconnected port object");
            }
            calls.push(["port", message]);
          },
          disconnect() {
            if (disconnected) throw new Error("Port already disconnected");
            disconnected = true;
            calls.push(["disconnect"]);
          },
          remoteDisconnect() {
            disconnected = true;
            handlers.get("disconnect")?.();
          },
          deliver(message) { handlers.get("message")?.(message); },
        };
        calls.push(["connect", port.name]);
        ports.push(port);
        return port;
      },
    },
  };
  const ports = [];
  class MockEvent { constructor(type) { this.type = type; } }
  vm.runInNewContext(code, {
    window, document, chrome, URL, URLSearchParams, Event: MockEvent,
    InputEvent: MockEvent, HTMLTextAreaElement: MockTextarea,
    DataTransfer: MockTransfer, File: MockFile, MutationObserver: MockObserver,
    Uint8Array, atob, setInterval, clearInterval,
  });
  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  return {
    state, calls, uploads, ports, flush, getPrompt: () => composer.value, listeners,
    getStatus: () => statusElements.get("pdf-viewer-handoff-status")?.textContent,
    sendPdf() {
      const port = ports[0];
      assert.ok(port, "target port connected");
      port.deliver({ type: "begin", filename: "sample.pdf", byteLength: 4 });
      port.deliver({ type: "chunk", data: "JVBERg==" });
      port.deliver({ type: "end" });
    },
  };
}

test("inserts prompt before PDF upload, then clicks send while progress is still active", async () => {
  const app = setup();
  await app.flush();
  assert.equal(app.getPrompt(), prompt);
  assert.equal(app.uploads.length, 0);
  assert.equal(app.state.submitted, 0);
  assert.equal(app.getStatus(), "Preparing PDF for ChatGPT…");
  app.sendPdf();
  await app.flush();
  assert.equal(app.uploads.length, 1);
  assert.equal(app.state.progress, true);
  assert.equal(app.state.submitted, 1);
  assert.equal(app.state.sentPrompt, prompt);
  assert.ok(app.calls.some(([action, msg]) => action === "port" && msg.type === "finish"));
  assert.equal(app.getStatus(), undefined);
});

test("background ChatGPT tab can attach and send without layout rects or focus", async () => {
  const app = setup({ background: true });
  await app.flush();
  assert.equal(app.getPrompt(), prompt);
  app.sendPdf();
  await app.flush();
  assert.equal(app.state.submitted, 1);
  assert.equal(app.state.sentPrompt, prompt);
});

test("recovers the summary prompt after ChatGPT replaces the editor during upload", async () => {
  const app = setup({ hydrateDuringUpload: true });
  await app.flush();
  assert.equal(app.getPrompt(), prompt);
  app.sendPdf();
  await app.flush();
  assert.equal(app.state.submitted, 1);
  assert.equal(app.state.sentPrompt, prompt);
});

test("reused summary skips the PDF relay and submits the prompt", async () => {
  const app = setup({ attachmentRequired: false });
  await app.flush();
  assert.equal(app.ports.length, 0);
  assert.equal(app.state.submitted, 1);
  assert.equal(app.state.sentPrompt, prompt);
});

test("a disconnected port after complete PDF receipt does not invalidate a successful send", async () => {
  const app = setup();
  await app.flush();
  app.sendPdf();
  app.ports[0].remoteDisconnect();
  await app.flush();
  assert.equal(app.uploads.length, 1);
  assert.equal(app.state.submitted, 1);
  assert.equal(app.state.sentPrompt, prompt);
  assert.equal(app.getPrompt(), prompt);
  assert.ok(app.calls.some(([action, key]) => action === "remove" && key === storageKey));
  assert.equal(app.getStatus(), undefined);
});

test("a finish notification racing with disconnect preserves successful submission", async () => {
  const app = setup({ throwOnMessage: "finish" });
  await app.flush();
  app.sendPdf();
  await app.flush();
  assert.equal(app.state.submitted, 1);
  assert.equal(app.getPrompt(), prompt);
  assert.ok(app.calls.some(([action, key]) => action === "remove" && key === storageKey));
  assert.equal(app.getStatus(), undefined);
});

test("a failed cancellation still leaves an unsent draft and cleans up storage", async () => {
  const app = setup({ failAttachment: true, throwOnMessage: "cancel" });
  await app.flush();
  app.sendPdf();
  await app.flush();
  assert.equal(app.state.submitted, 0);
  assert.match(app.getPrompt(), /Attach it manually before sending/);
  assert.ok(app.calls.some(([action, key]) => action === "remove" && key === storageKey));
});

test("a disconnect before complete PDF receipt fails without sending a summary", async () => {
  const app = setup();
  await app.flush();
  app.ports[0].remoteDisconnect();
  await app.flush();
  assert.equal(app.state.submitted, 0);
  assert.equal(app.uploads.length, 0);
  assert.match(app.getPrompt(), /PDF transfer disconnected/);
  assert.ok(app.calls.some(([action, key]) => action === "remove" && key === storageKey));
});
