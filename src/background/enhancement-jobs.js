// Native messaging belongs to the extension worker, not the PDF viewer.
// The viewer is an observer once its complete input has been handed over.
(() => {
  const prefix = "pdf-magic-enhancement-job:";
  const finished = new Set(["complete", "save-needed", "failed"]);
  const stages = new Set(["preparing", "queued", "upload", "ollama", "paddleocr", "ocr", "review", "finalizing", "paused"]);
  const jobs = new Map();
  const storage = chrome.storage.session;
  const nativeHost = "org.pdfmagic.enhancer";
  const root = chrome.runtime.getURL("");
  const viewerPaths = [root + "src/viewer.html", root + "viewer.html"];
  const popupPaths = [root + "src/popup/enhancement.html", root + "popup/enhancement.html"];
  const senderPath = sender => (sender?.url || "").split(/[?#]/, 1)[0];
  // A native port normally keeps MV3 alive. If the worker was nevertheless
  // restarted, there is no live native channel to reattach to. Never replay
  // such a job automatically or leave a stale record pretending to be active.
  const initialized = storage.get(null).then(async entries => {
    const updates = {};
    for (const [key, row] of Object.entries(entries)) {
      if (key.startsWith(prefix) && row && !finished.has(row.stage)) {
        updates[key] = { name: row.name, stage: "failed", updated: Date.now(),
          error: "The background enhancer was interrupted. Start the enhancement again." };
      }
    }
    if (Object.keys(updates).length) await storage.set(updates);
  }).catch(() => {});

  function displayName(source) {
    try {
      const url = new URL(source);
      if (url.protocol === "file:") {
        const name = decodeURIComponent(url.pathname.split("/").at(-1));
        if (/^[^/\\\p{Cc}]+$/u.test(name)) return name.slice(0, 100);
      }
    } catch { /* Do not display the original URL. */ }
    return "PDF enhancement";
  }

  function localOutput(value) {
    try {
      const url = new URL(value);
      return url.protocol === "file:" && !url.search && !url.hash && !url.username && !url.password ? url.href : null;
    } catch { return null; }
  }

  function save(job) {
    const snapshot = { ...job.record, updated: Date.now() };
    job.writes = job.writes.then(() => storage.set({ [job.key]: snapshot })).catch(() => {});
    return job.writes;
  }

  function notify(job, message) {
    try { job.viewer?.postMessage(message); } catch { job.viewer = null; }
  }

  function progress(job, stage, completed, total) {
    if (!stages.has(stage)) return;
    if (job.record.paused) job.pausedStage = stage;
    else job.record.stage = stage;
    delete job.record.completed;
    delete job.record.total;
    if (["ocr", "review"].includes(stage) && Number.isSafeInteger(completed) &&
        Number.isSafeInteger(total) && completed >= 0 && total > 0 && completed <= total) {
      Object.assign(job.record, { completed, total });
    }
    void save(job);
    notify(job, { type: "progress", stage, completed, total });
  }

  function control(job, response) {
    const state = response.state;
    if (state === "ready") job.record.controllable = true;
    else if (state === "paused") {
      job.pausedStage = job.record.stage;
      job.record.stage = "paused";
      job.record.paused = true;
    } else if (state === "resumed") {
      job.record.stage = job.pausedStage || "review";
      job.record.paused = false;
    } else if (state === "done") job.record.controllable = false;
    void save(job);
    notify(job, response);
  }

  async function terminal(job, response) {
    if (job.done) return;
    job.done = true;
    clearInterval(job.heartbeat);
    job.chunks = [];
    delete job.record.controllable;
    delete job.record.paused;
    delete job.record.completed;
    delete job.record.total;
    const outputUrl = response?.ok && localOutput(response.outputUrl);
    if (outputUrl) {
      let saveNeeded = false;
      if (new URL(job.input.sourceUrl).protocol === "file:") {
        try {
          saveNeeded = decodeURIComponent(new URL(".", job.input.sourceUrl).href) !==
            decodeURIComponent(new URL(".", outputUrl).href);
        } catch { saveNeeded = true; }
      }
      Object.assign(job.record, { stage: saveNeeded ? "save-needed" : "complete", outputUrl });
      response = { ok: true, outputUrl };
    } else {
      // Native errors may contain a private path. Deliver full diagnostics only
      // to the original viewer; keep the popup's record free of source paths.
      job.record.stage = "failed";
      const detail = String(response?.error || "");
      const nativeUnavailable = /native.*(?:host|messag)|host.*(?:not found|not configured)|enhancer script not found/i.test(detail);
      job.record.error = !job.accepted ? "The PDF transfer was interrupted before enhancement began."
        : nativeUnavailable ? "The local enhancer is unavailable. Open a PDF to run enhancer setup."
        : "The local enhancer did not complete.";
      response = { ok: false, error: response?.error || "PDF enhancer did not return a local copy" };
    }
    job.input = null;
    await save(job);
    notify(job, response);
    jobs.delete(job.key);
    try {
      const rows = await storage.get(null);
      const old = Object.entries(rows).filter(([key, row]) =>
        key.startsWith(prefix) && key !== job.key && row && finished.has(row.stage))
        .sort((a, b) => b[1].updated - a[1].updated).slice(9).map(([key]) => key);
      if (old.length) await storage.remove(old);
    } catch { /* Storage is best effort. */ }
  }

  async function runNative(job, local) {
    const port = chrome.runtime.connectNative(nativeHost);
    job.native = port;
    let request;
    let disconnected = false;
    let disconnectMessage;
    let started = false;
    port.onMessage.addListener(response => {
      if (response?.type === "progress") {
        if (local && !started) job.chunks = [];
        started = true;
        progress(job, response.stage, response.completed, response.total);
      } else if (response?.type === "enhancement-control") control(job, response);
      else {
        const pending = request;
        request = null;
        if (response?.ok) pending?.resolve(response);
        else pending?.reject(new Error(response?.error || "PDF enhancer failed"));
      }
    });
    port.onDisconnect.addListener(() => {
      disconnected = true;
      disconnectMessage = chrome.runtime.lastError?.message || "PDF enhancer disconnected";
      request?.reject(new Error(disconnectMessage));
      request = null;
    });
    function send(message) {
      if (disconnected) return Promise.reject(new Error(disconnectMessage));
      return new Promise((resolve, reject) => {
        request = { resolve, reject };
        try { port.postMessage(message); } catch (error) { request = null; reject(error); }
      });
    }
    try {
      if (local) {
        const { byteLength, ...metadata } = job.input;
        return await send({ ...metadata, action: "enhance-pdf" });
      }
      progress(job, "upload", 0, job.input.byteLength);
      await send({ ...job.input, action: "enhance-pdf-start" });
      let offset = 0;
      for (const chunk of job.chunks) {
        await send({ action: "enhance-pdf-chunk", data: chunk.data });
        offset += chunk.size;
        progress(job, "upload", offset, job.input.byteLength);
      }
      job.chunks = [];
      progress(job, "ocr");
      return await send({ action: "enhance-pdf-finish" });
    } catch (error) {
      // Only an early access-denied local path failure can safely retry with
      // the already-handed-off bytes. Never replay work once native progress.
      if (local && !started && /^\[Errno (?:1|13)\] /.test(error.message)) return null;
      throw error;
    } finally {
      job.native = null;
      port.disconnect();
    }
  }

  async function run(job) {
    try {
      const local = new URL(job.input.sourceUrl).protocol === "file:";
      let result;
      if (local) result = await runNative(job, true);
      if (!result) result = await runNative(job, false);
      await terminal(job, result);
    } catch (error) {
      await terminal(job, { ok: false, error: error.message });
    }
  }

  function validInput(input) {
    try {
      const source = new URL(input.sourceUrl);
      const reference = new URL(input.referenceUrl);
      return ["file:", "http:", "https:", "blob:", "data:"].includes(source.protocol) &&
        Boolean(reference.protocol) &&
        Number.isSafeInteger(input.byteLength) && input.byteLength > 0;
    } catch { return false; }
  }

  chrome.runtime.onConnect.addListener(viewer => {
    if (viewer.name !== "pdf-magic-enhancement") return;
    if (!viewerPaths.includes(senderPath(viewer.sender))) {
      viewer.disconnect();
      return;
    }
    const job = {
      key: prefix + crypto.randomUUID(), viewer, record: { name: "PDF enhancement", stage: "preparing" },
      chunks: [], received: 0, input: null, done: false, accepted: false, writes: initialized,
    };
    jobs.set(job.key, job);
    job.heartbeat = setInterval(() => void save(job), 30_000);
    void save(job);

    viewer.onMessage.addListener(message => {
      if (job.done) return;
      if (job.accepted) {
        if (["enhance-pdf-pause", "enhance-pdf-resume"].includes(message?.action) && job.record.controllable) {
          try { job.native?.postMessage({ action: message.action }); } catch { /* Disconnection settles the job. */ }
        }
        return;
      }
      if (message?.action === "enhance-pdf-start" && !job.input && validInput(message)) {
        // Only these existing enhancement options are accepted, not arbitrary
        // native-host commands.
        const { sourceUrl, referenceUrl, byteLength, enhancementMode, extractModel, reviewModel,
          advancedReviewModel, performanceProfile } = message;
        job.input = { sourceUrl, referenceUrl, byteLength, enhancementMode, extractModel,
          reviewModel, advancedReviewModel, performanceProfile, progress: true, pauseControl: true };
        job.record.name = displayName(sourceUrl);
        progress(job, "upload", 0, byteLength);
        notify(job, { ok: true });
      } else if (message?.action === "enhance-pdf-chunk" && job.input) {
        try {
          const size = atob(message.data).length;
          if (!size || size > 256 * 1024 || job.received + size > job.input.byteLength) throw new Error();
          job.chunks.push({ data: message.data, size });
          job.received += size;
          notify(job, { ok: true });
        } catch {
          void terminal(job, { ok: false, error: "Invalid PDF transfer chunk" });
        }
      } else if (message?.action === "enhance-pdf-finish" && job.input && job.received === job.input.byteLength) {
        // From this point the job owns every byte and no longer needs the tab.
        job.accepted = true;
        progress(job, "queued");
        notify(job, { type: "enhancement-accepted" });
        void run(job);
      } else {
        void terminal(job, { ok: false, error: "Incomplete PDF transfer" });
      }
    });
    viewer.onDisconnect.addListener(() => {
      job.viewer = null;
      if (!job.accepted && !job.done) void terminal(job, { ok: false, error: "PDF tab closed before the transfer finished" });
    });
  });

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== "pdf-magic:enhancement-control" || !popupPaths.includes(senderPath(sender))) return;
    const job = jobs.get(message.id);
    if (!job || !job.record.controllable || !job.native || !["pause", "resume"].includes(message.action)) {
      respond(false);
      return;
    }
    try {
      job.native.postMessage({ action: "enhance-pdf-" + message.action });
      respond(true);
    } catch { respond(false); }
  });
})();
