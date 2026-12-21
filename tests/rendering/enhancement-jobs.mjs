import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { recentJobs, trackEnhancement } from "../../src/viewer/enhancement/jobs.js";

test("only job state, page progress, and a safe display name are stored", async () => {
  const entries = {};
  const storage = {
    async set(update) { Object.assign(entries, update); },
    async get() { return entries; },
    async remove(keys) { for (const key of keys) delete entries[key]; },
  };
  const job = trackEnhancement(storage);
  try {
    job.source("file:///Users/Private/My%20Book.pdf?secret=1");
    job.update("review", 6, 104);
    await setImmediate();
    const [active] = recentJobs(entries);
    assert.equal(active.name, "My Book.pdf");
    assert.equal(active.active, true);
    assert.equal(active.completed, 6);
    assert.equal(active.total, 104);
    assert.doesNotMatch(JSON.stringify(entries), /Users|Private|secret/);
    job.source("https://example.test/secret.pdf?private=1");
    job.update("upload", 1300, 2200);
    await setImmediate();
    const [remote] = recentJobs(entries);
    assert.equal(remote.name, "PDF enhancement");
    assert.equal(remote.completed, undefined, "upload bytes must not be shown as pages");
  } finally {
    job.finish("save-needed");
  }
  await setImmediate();
  const [finished] = recentJobs(entries);
  assert.equal(finished.label, "Ready to save");
  assert.equal(finished.active, false);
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
