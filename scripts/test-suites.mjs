import { readdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const testDirectoryUrl = new URL("../tests/", import.meta.url);

// Explicit feature ownership: unlisted or multiply assigned tests fail CI.
export const suites = Object.freeze({
  "rendering": [
    "rendering/document-memory.test.mjs",
    "rendering/enhance-failure.test.mjs",
    "rendering/enhance-pdf.test.mjs",
    "rendering/enhancer-setup.test.mjs",
    "rendering/first-page-position.test.mjs",
    "rendering/highlight-regions.test.mjs",
    "rendering/image-gallery.test.mjs",
    "rendering/initial-page.test.mjs",
    "rendering/loading-image-setting.test.mjs",
    "rendering/loading-screen.test.mjs",
    "rendering/page-previews.test.mjs",
    "rendering/page-resume.test.mjs",
    "rendering/pdf-source.test.mjs",
    "rendering/print-renderer.test.mjs",
    "rendering/render-window.test.mjs",
    "rendering/two-page-layout.test.mjs",
    "rendering/zoom-position.test.mjs"
  ],
  "navigation": [
    "navigation/document-scrubber.test.mjs",
    "navigation/minimap-cache.test.mjs",
    "navigation/minimap-position.test.mjs",
    "navigation/minimap.test.mjs",
    "navigation/outline-filter.test.mjs",
    "navigation/page-jump.test.mjs",
    "navigation/page-number-input.test.mjs",
    "navigation/page-tab-labels.test.mjs",
    "navigation/pdf-tab-recovery.test.mjs",
    "navigation/printed-contents.test.mjs",
    "navigation/printed-page-jump.test.mjs",
    "navigation/rapid-page-navigation.test.mjs",
    "navigation/reading-return-cue.test.mjs"
  ],
  "references": [
    "references/clickable-reference-links.test.mjs",
    "references/section-cross-references.test.mjs"
  ],
  "footnotes": [
    "footnotes/click-copy.test.mjs",
    "footnotes/continuation-pdf.test.mjs",
    "footnotes/cross-references.test.mjs",
    "footnotes/fallback-wrap.test.mjs",
    "footnotes/jump.test.mjs",
    "footnotes/scanned-hearing.test.mjs",
    "footnotes/scanned-petition.test.mjs"
  ],
  "search": [
    "search/text-fragment-link.test.mjs",
    "search/empty-state.test.mjs",
    "search/highlight-cues.test.mjs",
    "search/matches.test.mjs",
    "search/navigation.test.mjs",
    "search/selected-text.test.mjs",
    "search/text-normalization.test.mjs",
    "search/url-wrapping.test.mjs"
  ],
  "selection": [
    "selection/auto-copy.test.mjs",
    "selection/clipboard-fallback.test.mjs",
    "selection/markdown-copy.test.mjs",
    "selection/paragraph-double-click.test.mjs",
    "selection/gaps.test.mjs",
    "selection/lines.test.mjs",
    "selection/notes.test.mjs",
    "selection/tagged-paragraph-copy.test.mjs",
    "selection/terminal-punctuation.test.mjs"
  ],
  "document": [
    "document/reference-url.test.mjs",
    "document/title.test.mjs",
    "document/local-file-favicon.test.mjs",
    "document/metadata-date.test.mjs",
    "document/metadata-doi.test.mjs",
    "document/raw-metadata.test.mjs"
  ],
  "appearance": [
    "appearance/accent-color.test.mjs",
    "appearance/narrow-viewer-layout.test.mjs",
    "appearance/plain-html-dark-mode.test.mjs",
    "appearance/scanned-page-images.test.mjs"
  ],
  "chatgpt": [
    "chatgpt/pdf-relay.test.mjs",
    "chatgpt/summary-handoff.test.mjs",
    "chatgpt/summary-popup.test.mjs"
  ],
  "security": [
    "security/extension-contract.test.mjs"
  ]
});

async function collectTests(directory, prefix = "") {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const name = prefix + entry.name;
    if (entry.isDirectory()) files.push(...await collectTests(new URL(entry.name + "/", directory), name + "/"));
    else if (entry.isFile() && name.endsWith(".test.mjs")) files.push(name);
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
