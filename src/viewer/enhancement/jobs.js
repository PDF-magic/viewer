const prefix = "pdf-magic-enhancement-job:";
const maxAge = 10 * 60 * 1000;
const labels = {
  preparing: "Preparing", queued: "Waiting in queue", upload: "Sending PDF",
  ollama: "Starting local review", paddleocr: "Preparing OCR", ocr: "Checking text and structure",
  review: "Reviewing text", finalizing: "Saving enhanced PDF", paused: "Paused",
  complete: "Enhanced copy ready", "save-needed": "Ready to save", failed: "Enhancement failed",
};
const finished = new Set(["complete", "save-needed", "failed"]);

export function recentJobs(entries, now = Date.now()) {
  return Object.entries(entries).filter(([key, job]) =>
    key.startsWith(prefix) && job && Object.hasOwn(labels, job.stage) &&
    Number.isFinite(job.updated) && typeof job.name === "string").map(([id, job]) => ({
    ...job, id, active: !finished.has(job.stage) && now - job.updated < maxAge,
    label: !finished.has(job.stage) && now - job.updated >= maxAge ? "Status unavailable" : labels[job.stage],
  })).sort((a, b) => Number(b.active) - Number(a.active) || b.updated - a.updated).slice(0, 10);
}
