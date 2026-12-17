import assert from "node:assert/strict";
import test from "node:test";
import { candidateForPage, footnotesForPage } from "../../src/viewer/navigation/footnotes/index.js";

// A condensed text-layer reproduction of NBER w9126, printed page 19:
// footnote 19 wraps to two hanging lines and a printed page counter follows.
const viewport = {
  width: 612, height: 792,
  convertToViewportPoint(x, y) { return [x, 792 - y]; },
};

function line(text, x, y, width, height = 11) {
  return { str: text, width, height, transform: [1, 0, 0, height, x, 792 - y] };
}

test("fallback footnote highlights every wrapped line, excluding the prior note and page number", () => {
  const items = [
    line("18 The miscellaneous category is omitted.", 90, 615, 275),
    line("from the regressions.", 71, 629, 140),
    line("19 Two firms reached agreement before the annual", 90, 652, 420),
    line("meeting; the statistical analysis is unchanged.", 71, 666, 410),
    line("The indicator remains one or zero.", 71, 680, 295),
    line("19", 301, 733, 12, 12),
  ];
  const note = candidateForPage(items, viewport, 19, 19, 19);
  assert.ok(note);
  assert.equal(note.highlightRegions.length, 3);
  assert.match(note.text, /statistical analysis is unchanged/);
  assert.match(note.text, /remains one or zero/);
  assert.doesNotMatch(note.text, /miscellaneous|regressions/);
  assert.ok(note.highlightRegions.every((region) => region.top > 0.8 && region.top < 0.9));
});

test("fallback footnote stops before an adjacent numbered note", () => {
  const items = [
    line("19 First note spans", 90, 652, 250),
    line("another line of text.", 71, 666, 210),
    line("20 Next footnote starts here.", 90, 681, 320),
  ];
  const note = candidateForPage(items, viewport, 19, 19, 19);
  assert.ok(note);
  assert.equal(note.highlightRegions.length, 2);
  assert.doesNotMatch(note.text, /Next footnote/);
});

test("indexed footnote recovers wrapped lines with different PDF text heights", () => {
  const items = [
    line("A representative paragraph above the notes.", 71, 220, 400, 16),
    line("19", 91, 647, 12, 8),
    line("Two firms agreed before the annual meeting;", 104, 652, 415, 11),
    line("the analysis remains unchanged for the sample.", 71, 667, 432, 14),
    line("The proxy-fight indicator stays one or zero.", 71, 683, 395, 14),
    line("19", 301, 733, 12, 14),
  ];
  const note = footnotesForPage(items, viewport, 19).find((entry) => entry.number === 19);
  assert.ok(note);
  assert.match(note.text, /analysis remains unchanged/);
  assert.match(note.text, /indicator stays one or zero/);
  assert.ok(note.highlightRegions.length >= 3);
  assert.doesNotMatch(note.text, /representative paragraph/);
});

test("Federal Register page 133 links OCR-flattened note 7 to its printed citation", async () => {
  const { readFile } = await import("node:fs/promises");
  const { footnotesForPage } = await import("../../src/viewer/navigation/footnotes/index.js");
  const { findClickableReferences } = await import("../../src/viewer/navigation/clickable-reference-links.js");
  const { width, height, items } = JSON.parse(await readFile(
    new URL("../fixtures/footnotes/federal-register-1982-page-133.json", import.meta.url), "utf8"));
  function atScale(scale) {
    return {
      width: width * scale,
      height: height * scale,
      scale,
      clone: ({ scale: next }) => atScale(next),
      convertToViewportPoint: (x, y) => [x * scale, (height - y) * scale],
    };
  }
  const viewport = atScale(1);
  const note = footnotesForPage(items, viewport, 133).find(item => item.number === 7);
  assert.equal(note.columnIndex, 1, "note belongs to the middle print column");
  assert.match(note.text, /^See Securities Exchange Act Release No\. 18397 \(January 7,1982\), 47 FR \d+\.$/);
  assert.ok(note.highlightRegions.length > 1);
  assert.ok(note.highlightRegions.every(region => region.pageNumber === 133));
  for (const scale of [0.67, 0.8, 1, 1.7, 2]) {
    const links = findClickableReferences(items, { pageCount: 200, viewport: atScale(scale) })
      .filter(ref => ref.kind === "footnote" && ref.number === 7);
    assert.deepEqual(links.map(ref => items[ref.itemIndex].str.slice(ref.start, ref.end)),
      ["7", "1"], `both links remain available at viewport scale ${scale}`);
  }

  const ambiguous = items.map(item => item.str.includes("criteria.7In")
    ? { ...item, str: item.str + " compare.6Some other source" } : item);
  assert.ok(!footnotesForPage(ambiguous, viewport, 133).some(item => item.number === 7),
    "do not guess when missing definition labels cannot be associated uniquely");
});
