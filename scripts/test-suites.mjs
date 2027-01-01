import { readdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const testDirectoryUrl = new URL("../tests/", import.meta.url);

// Explicit feature ownership: unlisted or multiply assigned tests fail CI.
export const suites = Object.freeze({
  "rendering": [
    "rendering/document-memory.mjs",
    "rendering/enhance-failure.mjs",
    "rendering/enhance-pdf.mjs",
    "rendering/enhancement-jobs.mjs",
    "rendering/enhancer-setup.mjs",
    "rendering/first-page-position.mjs",
    "rendering/highlight-regions.mjs",
    "rendering/image-gallery.mjs",
    "rendering/initial-page.mjs",
    "rendering/loading-image-setting.mjs",
    "rendering/loading-screen.mjs",
    "rendering/page-previews.mjs",
    "rendering/page-resume.mjs",
    "rendering/pdf-source.mjs",
    "rendering/print-renderer.mjs",
    "rendering/render-window.mjs",
    "rendering/two-page-layout.mjs",
    "rendering/zoom-position.mjs"
  ],
  "navigation": [
    "navigation/document-scrubber.mjs",
    "navigation/minimap/cache.mjs",
    "navigation/minimap/position.mjs",
    "navigation/minimap/index.mjs",
    "navigation/outline-filter.mjs",
    "navigation/section-text-links.mjs",
    "navigation/page-jump.mjs",
    "navigation/page-number-input.mjs",
    "navigation/tabs/labels.mjs",
    "navigation/tabs/recovery.mjs",
    "navigation/printed/contents.mjs",
    "navigation/printed/page-jump.mjs",
    "navigation/rapid-page-navigation.mjs",
    "navigation/reading-return-cue.mjs"
  ],
  "references": [
    "references/clickable-reference-links.mjs",
    "references/section-cross-references.mjs"
  ],
  "footnotes": [
    "footnotes/click-copy.mjs",
    "footnotes/continuation-pdf.mjs",
    "footnotes/cross-references.mjs",
    "footnotes/fallback-wrap.mjs",
    "footnotes/jump.mjs",
    "footnotes/scanned-hearing.mjs",
    "footnotes/scanned-petition.mjs"
  ],
  "search": [
    "search/text-fragment-link.mjs",
    "search/empty-state.mjs",
    "search/highlight-cues.mjs",
    "search/matches.mjs",
    "search/navigation.mjs",
    "search/selected-text.mjs",
    "search/text-normalization.mjs",
    "search/url-wrapping.mjs"
  ],
  "selection": [
    "selection/auto-copy.mjs",
    "selection/clipboard-fallback.mjs",
    "selection/markdown-copy.mjs",
    "selection/paragraph-double-click.mjs",
    "selection/gaps.mjs",
    "selection/lines.mjs",
    "selection/notes.mjs",
    "selection/tagged-paragraph-copy.mjs",
    "selection/terminal-punctuation.mjs"
  ],
  "document": [
    "document/reference-url.mjs",
    "document/file-sharing.mjs",
    "document/title.mjs",
    "document/local-file-favicon.mjs",
    "document/metadata-date.mjs",
    "document/metadata-doi.mjs",
    "document/raw-metadata.mjs"
  ],
  "appearance": [
    "appearance/accent-color.mjs",
    "appearance/popup-settings.mjs",
    "appearance/narrow-viewer-layout.mjs",
    "appearance/plain-html-dark-mode.mjs",
    "appearance/scanned-page-images.mjs"
  ],
  "chatgpt": [
    "chatgpt/pdf-relay.mjs",
    "chatgpt/summary-handoff.mjs",
    "chatgpt/summary-popup.mjs"
  ],
  "security": [
    "security/extension-contract.mjs"
  ]
});

async function collectTests(directory, prefix = "") {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const name = prefix + entry.name;
    if (entry.isDirectory()) {
      if (name !== "fixtures") files.push(...await collectTests(new URL(entry.name + "/", directory), name + "/"));
    }
    else if (entry.isFile() && name.endsWith(".mjs")) files.push(name);
  }
  return files;
}

const present = (await collectTests(testDirectoryUrl)).sort();
const ownership = new Map(present.map((name) => [name, []]));
const missing = [];

for (const [suite, names] of Object.entries(suites)) {
  if (!names.length) throw new Error("Empty test suite: " + suite);
  for (const name of names) {
    if (!ownership.has(name)) missing.push(suite + ": " + name);
    else ownership.get(name).push(suite);
  }
}
const unowned = [...ownership].filter(([, owners]) => owners.length === 0).map(([name]) => name);
const duplicated = [...ownership].filter(([, owners]) => owners.length > 1).map(([name, owners]) => name + " (" + owners.join(", ") + ")");
if (missing.length || unowned.length || duplicated.length) {
  throw new Error([
    "Invalid CI feature test ownership:",
    ...missing.map((line) => "  missing: " + line),
    ...unowned.map((line) => "  unowned: " + line),
    ...duplicated.map((line) => "  duplicate: " + line),
  ].join("\n"));
}

const suite = process.argv[2] || "all";
if (suite === "--list") {
  for (const [name, files] of Object.entries(suites)) console.log(name.padEnd(12) + " " + files.length + " files");
  console.log("Total: " + present.length + " JavaScript test files; each belongs to exactly one suite.");
} else {
  if (suite !== "all" && !Object.hasOwn(suites, suite)) {
    throw new Error("Unknown suite '" + suite + "'. Expected: " + Object.keys(suites).join(", ") + ", all, or --list");
  }
  const selected = suite === "all" ? present : suites[suite];
  console.log("Running " + selected.length + " " + suite + " test files");
  const files = selected.map((name) => fileURLToPath(new URL(name, testDirectoryUrl)));
  const command = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit" });
  if (command.error) throw command.error;
  if (command.signal) throw new Error("Node test runner terminated by " + command.signal);
  process.exitCode = command.status ?? 1;
}
