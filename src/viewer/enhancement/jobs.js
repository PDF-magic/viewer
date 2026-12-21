const prefix = "pdf-magic-enhancement-job:";
const maxAge = 10 * 60 * 1000;
const labels = {
  preparing: "Preparing", queued: "Waiting in queue", upload: "Sending PDF",
  ollama: "Starting local review", paddleocr: "Preparing OCR", ocr: "Checking text and structure",
  review: "Reviewing text", finalizing: "Saving enhanced PDF", paused: "Paused",
  complete: "Enhanced copy ready", "save-needed": "Ready to save", failed: "Enhancement failed",
};
const finished = new Set(["complete", "save-needed", "failed"]);

function nameFor(source) {
  try {
    const url = new URL(source);
    if (url.protocol === "file:") {
      const name = decodeURIComponent(url.pathname.split("/").at(-1));
      if (/^[^/\\\p{Cc}]+$/u.test(name)) return name.slice(0, 100);
    }
  } catch { /* Never display a URL or path. */ }
  return "PDF enhancement";
}

export function recentJobs(entries, now = Date.now()) {
  return Object.entries(entries).filter(([key, job]) =>
    key.startsWith(prefix) && job && Object.hasOwn(labels, job.stage) &&
    Number.isFinite(job.updated) && typeof job.name === "string").map(([, job]) => ({
    ...job, active: !finished.has(job.stage) && now - job.updated < maxAge,
    label: !finished.has(job.stage) && now - job.updated >= maxAge ? "Status unavailable" : labels[job.stage],
  })).sort((a, b) => Number(b.active) - Number(a.active) || b.updated - a.updated).slice(0, 10);
}

export function trackEnhancement(storage = globalThis.chrome?.storage?.session) {
  if (!storage) return { update() {}, source() {}, finish() {} };
  const key = prefix + crypto.randomUUID();
  let record = { name: "PDF enhancement", stage: "preparing" };
  let writes = Promise.resolve();
  function save() {
    const update = { ...record, updated: Date.now() };
    writes = writes.then(() => storage.set({ [key]: update })).catch(() => {});
  }
  const heartbeat = setInterval(save, 30_000);
  save();
  return {
    source(url) { record.name = nameFor(url); save(); },
    update(stage, completed, total) {
      if (!Object.hasOwn(labels, stage)) return;
      record = { name: record.name, stage };
      if (["ocr", "review"].includes(stage) && Number.isSafeInteger(completed) &&
          Number.isSafeInteger(total) && completed >= 0 && total > 0 && completed <= total) {
        Object.assign(record, { completed, total });
      }
      save();
    },
    finish(stage) {
      clearInterval(heartbeat);
      this.update(stage);
      return writes.then(async () => {
        const entries = await storage.get(null);
        const old = Object.entries(entries).filter(([id, row]) => id.startsWith(prefix) &&
          id !== key && row && (finished.has(row.stage) || Date.now() - row.updated >= maxAge))
          .sort((a, b) => b[1].updated - a[1].updated).slice(9).map(([id]) => id);
        if (old.length) await storage.remove(old);
      }).catch(() => {});
    },
  };
}
