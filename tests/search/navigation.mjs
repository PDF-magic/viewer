import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { normalizePastedSearch, searchResultExcerpt, visibleSearchResults } from "../../src/viewer/search/results.js";
import { findSearchMatches } from "../../src/viewer/search/matches.js";

const viewerSource = readFileSync(new URL("../../src/viewer/viewer.js", import.meta.url), "utf8");

test("search shows the active result and total result count", () => {
  assert.match(
    viewerSource,
    /searchCount\.textContent = `\$\{activeSearchIndex \+ 1\} \/ \$\{searchMatches\.length\}`;/,
  );
});

test("Enter advances to the next search result and Shift+Enter goes back", () => {
  assert.match(
    viewerSource,
    /searchInput\.addEventListener\("keydown", \(event\) => \{[\s\S]*?if \(event\.key === "Enter"\) \{[\s\S]*?stepSearch\(event\.shiftKey \? -1 : 1\);/,
  );
});

test("a pasted multiline phrase creates one row with both lines and its highlight ordinal", () => {
  const items = [{ str: "keep a visible", hasEOL: true }, { str: "result across lines" }];
  const query = normalizePastedSearch("visible\r\nresult");
  assert.equal(query, "visible result");
  const [match] = findSearchMatches(items, query);
  assert.ok(match);
  assert.deepEqual(visibleSearchResults([{ pageNumber: 4, ordinal: match.ordinal,
    excerpt: searchResultExcerpt(items, match.ranges) }], 0), [
    { pageNumber: 4, ordinal: 0, excerpt: "visible result", index: 0, active: true },
  ]);
  assert.match(viewerSource, /searchInput\.addEventListener\("paste"[\s\S]+?setRangeText\(query/);
  assert.match(viewerSource, /searchResultsList\.addEventListener\("click"[\s\S]+?showSearchMatch/);
});

test("result list stays bounded while keeping the active result navigable", () => {
  const matches = Array.from({ length: 40 }, (_, ordinal) => ({ ordinal }));
  assert.equal(visibleSearchResults(matches, 39).length, 9);
  assert.equal(visibleSearchResults(matches, 39).at(-1).index, 39);
  assert.deepEqual(visibleSearchResults(matches, -1), []);
});
