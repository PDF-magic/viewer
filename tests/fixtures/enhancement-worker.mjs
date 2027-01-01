import { readFileSync } from "node:fs";
import vm from "node:vm";

const code = readFileSync(new URL("../../src/background/enhancement-jobs.js", import.meta.url), "utf8");

export function enhancementWorker(runtime, entries = {}) {
  const listeners = [];
  const controls = [];
  const intervals = new Set();
  const storage = {
    async set(update) { Object.assign(entries, structuredClone(update)); },
    async get() { return structuredClone(entries); },
    async remove(keys) { for (const key of keys) delete entries[key]; },
  };
  vm.runInNewContext(code, {
    URL, crypto, atob,
    setInterval(callback) { const id = Symbol(); intervals.add(id); return id; },
    clearInterval(id) { intervals.delete(id); },
    chrome: {
      storage: { session: storage },
      runtime: {
        getURL: () => "chrome-extension://viewer/",
        connectNative: (...args) => runtime.connectNative(...args),
        get lastError() { return runtime.lastError; },
        onConnect: { addListener(fn) { listeners.push(fn); } },
        onMessage: { addListener(fn) { controls.push(fn); } },
      },
    },
  });
  return {
    entries, intervals,
    connect({ name }, senderUrl = "chrome-extension://viewer/src/viewer.html") {
      function endpoint() {
        const message = [];
        const disconnectListeners = [];
        return { message, disconnectListeners, onMessage: { addListener(fn) { message.push(fn); } },
          onDisconnect: { addListener(fn) { disconnectListeners.push(fn); } } };
      }
      const worker = endpoint();
      const client = endpoint();
      let closed = false;
      const disconnect = () => {
        if (closed) return;
        closed = true;
        for (const fn of worker.disconnectListeners) fn();
        for (const fn of client.disconnectListeners) fn();
      };
      Object.assign(worker, { name, sender: { url: senderUrl }, postMessage(value) {
        if (closed) throw new Error("Port disconnected");
        for (const fn of client.message) fn(value);
      }, disconnect });
      Object.assign(client, { name, postMessage(value) {
        if (closed) throw new Error("Port disconnected");
        for (const fn of worker.message) fn(value);
      }, disconnect });
      for (const listener of listeners) listener(worker);
      return client;
    },
    control(message, senderUrl = "chrome-extension://viewer/src/popup/enhancement.html") {
      return new Promise(resolve => {
        for (const listener of controls) listener(message, { url: senderUrl }, resolve);
      });
    },
  };
}
