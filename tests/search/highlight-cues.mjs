import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const searchCueSource = readFileSync(
  new URL("../../src/viewer/search/highlight/cues.js", import.meta.url),
  "utf8",
);

test("active search results center the highlighted content", () => {
  assert.match(searchCueSource, /let lastScrolledMatchKey = "";/);
  assert.match(
    searchCueSource,
    /activeHighlight\.scrollIntoView\(\{[\s\S]*?behavior: "instant",[\s\S]*?block: "center",[\s\S]*?inline: "nearest",[\s\S]*?\}\);/,
  );
  assert.match(searchCueSource, /if \(scrollKey !== lastScrolledMatchKey\)/);
});

const cueStyles = readFileSync(new URL("../../src/viewer/search/highlight/cues.css", import.meta.url), "utf8");

test("the Celestia-colored active search cue has separate light and dark palettes", () => {
  for (const property of ["fill", "outline", "arrow"]) {
    assert.equal(cueStyles.match(new RegExp("--active-search-" + property + ":", "g")).length, 2);
  }
  assert.match(cueStyles, /:root\[data-theme="light"\]/);
  assert.match(cueStyles, /search-highlight-active \.highlight-region-fill[\s\S]*?fill: var\(--active-search-fill\)/);
  assert.match(cueStyles, /stroke: var\(--active-search-outline\);\s*stroke-width: 2px/);
  assert.match(cueStyles, /border-left: 8px solid var\(--active-search-arrow\)/);
  assert.doesNotMatch(cueStyles, /255 179 0|#ffb300/i);
});
