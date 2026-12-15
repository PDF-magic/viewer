import assert from "node:assert/strict";
import test from "node:test";
import { fontTraits, hasPdfWordGap, markdownFromRuns, markPdfTextStyles, selectionToMarkdown, installMarkdownCopy } from "../../src/viewer/selection/markdown/copy.js";
import { markdownTableFromRuns } from "../../src/viewer/selection/markdown/table.js";

test("copies aligned scan data as a Markdown table and joins wrapped labels", () => {
  const run = (text, x, y, width) => ({ text, x, y, width, height: 8 });
  const runs = [
    { ...run("19", 330, 0, 10), artifact: true },
    run("Table 1", 20, 20, 32),
    run("1973", 144, 40, 20), run("1983", 221, 40, 20), run("1993", 300, 41, 20),
    run("Eligible Issues", 20, 56, 69), run("4,739", 140, 56, 28), run("70,397", 218, 56, 26), run("1,154,897", 291, 56, 38),
    run("Book-entry deliveries", 20, 71, 96), run("ae", 309, 71, 7),
    run("(market value)", 20, 79, 69), run("$176", 128, 79, 19), run("billion", 150, 79, 28),
    run("$3.57 trillion", 208, 79, 48), run("$27.8 trillion", 285, 79, 50),
    run("Source: Annual Reports", 250, 102, 100),
  ];
  assert.deepEqual(markdownTableFromRuns(runs), {
    first: 2, last: 15,
    text: [
      "|  | 1973 | 1983 | 1993 |",
      "| --- | --- | --- | --- |",
      "| Eligible Issues | 4,739 | 70,397 | 1,154,897 |",
      "| Book-entry deliveries (market value) | $176 billion | $3.57 trillion | $27.8 trillion |",
    ].join("\n"),
  });
  assert.equal(markdownTableFromRuns(runs.slice(2, 9)), null);
});

test("identifies original PDF font styles rather than PDF.js aliases", () => {
  assert.deepEqual(fontTraits({ name: "ABCDEF+TimesNewRomanPS-BoldItalicMT" }), { bold: true, italic: true });
  assert.deepEqual(fontTraits({ name: "Helvetica-Oblique" }), { bold: false, italic: true });
  assert.deepEqual(fontTraits({ name: "Times-Roman" }), { bold: false, italic: false });
  assert.deepEqual(fontTraits(null, { fontFamily: "serif" }), { bold: false, italic: false });
});

test("serializes mixed italic and bold text with underscores and stars", () => {
  assert.equal(markdownFromRuns([
    { text: "The " }, { text: "important", italic: true }, { text: " ", italic: true },
    { text: "finding", italic: true }, { text: " was " }, { text: "confirmed", bold: true },
    { text: "." },
  ]), "The _important finding_ was **confirmed**.");
});

test("escapes literal Markdown delimiters inside bold italic runs", () => {
  assert.equal(markdownFromRuns([{ text: " *result_[1]* ", italic: true, bold: true }]),
    "**_\\*result\\_\\[1\\]\\*_**");
});

test("retains boundaries between PDF lines and pages", () => {
  assert.equal(markdownFromRuns([
    { text: "first" }, { text: "second", newLine: true }, { text: "third", newPage: true },
  ]), "first\nsecond\n\nthird");
});

test("annotates only PDF.js text spans and tolerates unknown fonts", () => {
  const spans = [{ dataset: {} }, { dataset: {} }, { dataset: {} }];
  const fonts = { g_d0_f1: { name: "Helvetica-Bold" }, g_d0_f2: { name: "Times-Italic" } };
  markPdfTextStyles({ commonObjs: { get(name) { if (!(name in fonts)) throw Error("Font missing"); return fonts[name]; } } }, {
    items: [
      { str: "Good", fontName: "g_d0_f1" },
      { type: "beginMarkedContent" },
      { str: "news", fontName: "g_d0_f2", hasEOL: true },
      { str: "!", fontName: "unknown" },
    ], styles: {},
  }, spans);
  assert.deepEqual(spans.map(span => span.dataset), [
    { markdownItem: "true", markdownBold: "true" },
    { markdownItem: "true", markdownItalic: "true", markdownEol: "true" },
    { markdownItem: "true" },
  ]);
});

test("copies only a partial selection and leaves native copy untouched when disabled", () => {
  const page = {};
  const layer = { };
  const text = { textContent: "interesting", parentElement: layer };
  layer.closest = selector => selector === ".text-layer" ? layer : null;
  const span = { dataset: { markdownItem: "true", markdownItalic: "true" },
    closest: selector => selector === ".page" ? page : null };
  const selection = {
    isCollapsed: false, rangeCount: 1, anchorNode: text, focusNode: text,
    getRangeAt: () => ({
      intersectsNode: node => node === text,
      startContainer: text, startOffset: 0, endContainer: text, endOffset: 8,
    }),
  };
  const root = { contains: element => element === layer, querySelectorAll: () => [span] };
  const doc = {
    createTreeWalker: () => ({ nextNode() { if (this.done) return false; this.done = true; this.currentNode = text; return true; } }),
    getSelection: () => selection,
    addEventListener(type, handler) { assert.equal(type, "copy"); this.onCopy = handler; },
  };
  const oldNodeFilter = globalThis.NodeFilter;
  globalThis.NodeFilter = { SHOW_TEXT: 4 };
  try {
    assert.equal(selectionToMarkdown(root, selection, doc), "_interest_");
    const toggle = { checked: false };
    installMarkdownCopy(root, toggle, doc);
    let prevented = false;
    const written = {};
    const event = {
      clipboardData: { setData(type, value) { written[type] = value; } },
      preventDefault() { prevented = true; },
    };
    doc.onCopy(event);
    assert.equal(prevented, false);
    toggle.checked = true;
    doc.onCopy(event);
    assert.equal(written["text/plain"], "_interest_");
    assert.equal(written["text/markdown"], "_interest_");
    assert.equal(prevented, true);
    assert.equal(selectionToMarkdown(root, { ...selection, anchorNode: {} }, doc), null);
  } finally {
    if (oldNodeFilter === undefined) delete globalThis.NodeFilter;
    else globalThis.NodeFilter = oldNodeFilter;
  }
});


test("recovers whitespace before italic runs from PDF text geometry", () => {
  const item = (str, x, width, options = {}) => ({
    str, width, height: 10, dir: "ltr", transform: [10, 0, 0, 10, x, 100], ...options,
  });
  const plain = item("investing is", 100, 55, { fontName: "plain" });
  const italic = item("much too complex", 158, 89, { fontName: "italic" });
  const continued = item(" or requires a ", 247, 80, { fontName: "plain" });
  const spans = [{ dataset: {} }, { dataset: {} }, { dataset: {} }];
  markPdfTextStyles({ commonObjs: { get(name) {
    return { name: name === "italic" ? "Times-Italic" : "Times-Roman" };
  } } }, { items: [plain, italic, continued], styles: {} }, spans);
  assert.equal(spans[1].dataset.markdownSpaceBefore, "true");
  assert.equal(spans[2].dataset.markdownSpaceBefore, undefined);
  assert.equal(markdownFromRuns([
    { text: plain.str },
    { text: italic.str, italic: true, spaceBefore: spans[1].dataset.markdownSpaceBefore === "true" },
    { text: continued.str },
    { text: "full-time commitment,", italic: true },
  ]), "investing is _much too complex_ or requires a _full-time commitment,_");
});

test("restores missing word spaces at tight Federal Register column wraps", () => {
  // 50 FR 15913, PDF page 65: the OCR text layer emits one item per
  // printed line without hasEOL or trailing spaces.
  const lines = [
    "Exempt transfer",
    "agents would only be required to",
    "provide identifying information and",
    "provide responses to two basic",
    "questions",
  ];
  const items = lines.map((str, index) => ({
    str, fontName: "bold", width: str.length * 4.5, height: 10, dir: "ltr",
    transform: [10, 0, 0, 10, 80, 200 - index * 12],
  }));
  const spans = items.map(() => ({ dataset: {} }));
  markPdfTextStyles({ commonObjs: { get: () => ({ name: "Times-Bold" }) } },
    { items, styles: {} }, spans);
  assert.deepEqual(spans.slice(1).map(span => span.dataset.markdownSpaceBefore),
    ["true", "true", "true", "true"]);
  assert.equal(markdownFromRuns(items.map((item, index) => ({
    text: item.str, bold: true,
    spaceBefore: spans[index].dataset.markdownSpaceBefore === "true",
  }))), "**Exempt transfer agents would only be required to provide identifying information and provide responses to two basic questions**");

  // A second column on the right is not a continuation of the left.
  const columnItems = [items[0], { ...items[1], transform: [10, 0, 0, 10, 280, 188] }];
  const columnSpans = columnItems.map(() => ({ dataset: {} }));
  markPdfTextStyles({ commonObjs: { get: () => ({ name: "Times-Bold" }) } },
    { items: columnItems, styles: {} }, columnSpans);
  assert.equal(columnSpans[1].dataset.markdownSpaceBefore, undefined);
});

test("does not add spaces within words, before punctuation, or over existing whitespace", () => {
  const item = (str, x, width, options = {}) => ({
    str, width, height: 10, dir: "ltr", transform: [10, 0, 0, 10, x, 100], ...options,
  });
  assert.equal(hasPdfWordGap(item("pre", 100, 13), item("fix", 113, 12)), false);
  assert.equal(hasPdfWordGap(item("end", 100, 16), item(".", 116, 3)), false);
  assert.equal(hasPdfWordGap(item("is ", 100, 14), item("much", 114, 23)), false);
  assert.equal(markdownFromRuns([{ text: "is " }, { text: "much", italic: true, spaceBefore: true }]), "is _much_");
  assert.equal(markdownFromRuns([{ text: "pre" }, { text: "fix", italic: true }]), "pre_fix_");
});

test("handles rotated text but ignores baseline changes and existing line breaks", () => {
  const rotated = (str, y, width) => ({
    str, width, height: 10, dir: "ltr", transform: [0, 10, -10, 0, 100, y],
  });
  const plain = { str: "is", width: 9, height: 10, dir: "ltr", transform: [10, 0, 0, 10, 100, 100] };
  assert.equal(hasPdfWordGap(rotated("is", 100, 9), rotated("much", 112, 20)), true);
  assert.equal(hasPdfWordGap(plain, { ...plain, str: "much", transform: [10, 0, 0, 10, 113, 120] }), false);
  assert.equal(hasPdfWordGap({ ...plain, hasEOL: true }, { ...plain, str: "much", transform: [10, 0, 0, 10, 113, 100] }), false);
  assert.equal(markdownFromRuns([
    { text: "It is", role: "P", block: "2" },
    { text: "rather than research or trade", italic: true, spaceBefore: true,
      newLine: true, role: "P", block: "2" },
  ]), "It is _rather than research or trade_");
});

async function copyPetitionSelection(pageNumber, start, end, options = {}) {
  const { readFileSync } = await import("node:fs");
  const { appendFootnotesForPage } = await import("../../src/viewer/navigation/footnotes/index.js");
  const pages = JSON.parse(readFileSync(new URL("../fixtures/footnotes/sta-petition.json", import.meta.url)));
  const viewport = page => ({
    width: page.width, height: page.height,
    convertToViewportPoint: (x, y) => [x, page.height - y],
  });
  const operators = page => ({ fnArray: [], argsArray: page.rules.map(rule =>
    [null, [[0]], [rule.x, page.height - rule.y, rule.x + rule.width, page.height - rule.y]]) });
  const footnotes = [];
  let previousPageText;
  for (const page of pages.slice(0, pageNumber)) {
    appendFootnotesForPage(footnotes, page.items, viewport(page), page.n,
      operators(page), undefined, previousPageText);
    previousPageText = { items: page.items, viewport: viewport(page) };
  }

  const layer = { closest: selector => selector === ".text-layer" ? layer : null };
  const spans = [];
  const includedNodes = new Set();
  for (const page of [options.textPage ?? pages[pageNumber - 1]]) {
    const pageElement = { dataset: { page: String(page.n) } };
    const textItems = page.items.filter(item => typeof item.str === "string");
    const pageSpans = textItems.map((item, index) => {
      const node = { textContent: item.str, parentElement: layer };
      const span = { node, textContent: item.str, dataset: {},
        closest: selector => selector === ".page" ? pageElement : null };
      const include = index >= start && index <= end;
      if (include && item.str) includedNodes.add(node);
      return span;
    });
    markPdfTextStyles({ getViewport: () => viewport(page) },
      { items: page.items, styles: {} }, pageSpans);
    options.styleNote?.(pageSpans);
    spans.push(...pageSpans);
  }
  const selection = {
    isCollapsed: false, rangeCount: 1,
    anchorNode: [...includedNodes][0], focusNode: [...includedNodes].at(-1),
    getRangeAt: () => ({ intersectsNode: node => includedNodes.has(node),
      startContainer: null, endContainer: null }),
  };
  const doc = { createTreeWalker(span) {
    return { nextNode() {
      if (this.done) return false;
      this.done = true; this.currentNode = span.node; return true;
    } };
  } };
  const root = { contains: element => element === layer, querySelectorAll: () => spans };
  const oldNodeFilter = globalThis.NodeFilter;
  globalThis.NodeFilter = { SHOW_TEXT: 4 };
  try {
    return selectionToMarkdown(root, selection, doc, { footnotes, ...options });
  } finally {
    if (oldNodeFilter === undefined) delete globalThis.NodeFilter;
    else globalThis.NodeFilter = oldNodeFilter;
  }
}

test("separates scanned SEC petition footnote 11 from body text on the same page", async () => {
  const output = await copyPetitionSelection(5, 35, 65);
  assert.match(output, /transfer agents\.¹¹/);
  assert.match(output, /The relationship between a transfer agent and DTC is commercial in nature/);
  assert.match(output, /transfer agents\.¹¹\n\n\[11\]:/);
  assert.doesNotMatch(output, /develop policies, oversee/);
  assert.match(output, /organization it also may adopt/);
  assert.match(output, /take disciplinary action against/);
  assert.match(output, /\[11\]: In fact, immobilization of securities/);
  assert.ok(output.indexOf("[11]: In fact") < output.indexOf("DTC is subject"));
  assert.equal(output.slice(0, output.indexOf("[11]:")).includes("In fact, immobilization"), false);
});

test("preserves page boundaries rather than guessing continuity from nearby footnotes", () => {
  assert.equal(markdownFromRuns([
    { text: "develop" },
    { text: "policies", newPage: true, joinPreviousPage: true },
  ]), "develop\n\npolicies");
});

test("includes unselected note 12 immediately after its citing paragraph", async () => {
  const output = await copyPetitionSelection(6, 20, 42);
  assert.match(output, /Direct Registration System\.¹² DRS permits/);
  assert.match(output, /transfer agent\.\s*\n\n\[12\]: See, e\.g\., NASDAQ Rule 4350\(l\); Section 501\.00 of the NYSE Listed Company Manual\.\n\nTransfer agents/);
  assert.equal((output.match(/\[12\]:/g) || []).length, 1);
  assert.doesNotMatch(output, /\[\^12\]/);
});

test("includes a note for a partial paragraph selection and avoids duplicate selected definitions", async () => {
  const partial = await copyPetitionSelection(6, 26, 31);
  assert.match(partial, /System\.¹²/);
  assert.match(partial, /\n\n\[12\]: See, e\.g\., NASDAQ/);
  const selectedNote = await copyPetitionSelection(6, 20, 54);
  assert.equal((selectedNote.match(/\[12\]:/g) || []).length, 1);
  const withoutReference = await copyPetitionSelection(6, 34, 42);
  assert.doesNotMatch(withoutReference, /¹²|\[12\]/);
  const plain = await copyPetitionSelection(6, 20, 32, { markdown: false });
  assert.equal(plain, null);
});


test("preserves italics and bold in automatically included footnotes", async () => {
  const styleNote = spans => {
    spans[51].dataset.markdownItalic = "true";
    spans[53].dataset.markdownBold = "true";
  };
  const output = await copyPetitionSelection(6, 20, 32, { styleNote });
  assert.match(output, /\[12\]: _See, e\.g\.,_ \*\*NASDAQ Rule 4350\(l\); Section 501\.00 of the NYSE Listed Company Manual\.\*\*$/);
  const selectedNote = await copyPetitionSelection(6, 51, 53, { styleNote });
  assert.equal(selectedNote,
    "_See, e.g.,_ **NASDAQ Rule 4350(l); Section 501.00 of the NYSE Listed Company Manual.**");
  assert.doesNotMatch(selectedNote, /\[12\]:/);
});


test("does not prefix a footnote-only partial selection with its page or note identifier", () => {
  const layer = { closest: selector => selector === ".text-layer" ? layer : null };
  const node = { textContent: "29 15 U.S.C 78q-1(a)(3).", parentElement: layer };
  const page = { dataset: { page: "7" } };
  const span = {
    node, textContent: node.textContent,
    dataset: { markdownItem: "true", markdownXRatio: "0.2", markdownYRatio: "0.84" },
    closest: selector => selector === ".page" ? page : null,
  };
  const root = { contains: element => element === layer, querySelectorAll: () => [span] };
  const selection = {
    isCollapsed: false, rangeCount: 1, anchorNode: node, focusNode: node,
    getRangeAt: () => ({
      intersectsNode: candidate => candidate === node,
      startContainer: node, startOffset: 3, endContainer: node,
      endOffset: node.textContent.length,
    }),
  };
  const doc = { createTreeWalker() {
    return { nextNode() {
      if (this.done) return false;
      this.done = true;
      this.currentNode = node;
      return true;
    } };
  } };
  const footnotes = [{
    number: 29, text: "15 U.S.C 78q-1(a)(3). Unselected text.",
    highlightRegions: [{ pageNumber: 7, left: 0.1, top: 0.8, width: 0.7, height: 0.1 }],
  }];
  const oldNodeFilter = globalThis.NodeFilter;
  globalThis.NodeFilter = { SHOW_TEXT: 4 };
  try {
    assert.equal(selectionToMarkdown(root, selection, doc, { footnotes }),
      "15 U.S.C 78q-1(a)(3).");
  } finally {
    if (oldNodeFilter === undefined) delete globalThis.NodeFilter;
    else globalThis.NodeFilter = oldNodeFilter;
  }
});

test("copies inline footnote numbers as Unicode superscripts without HTML", () => {
  assert.equal(markdownFromRuns([
    { text: "Text. " }, { text: "12", footnoteReference: 12 },
    { text: " More." }, { text: "309", footnoteReference: 309 },
  ]), "Text.¹² More.³⁰⁹");
});

test("includes page 14 note 25 when OCR reads its raised marker as 2s", async () => {
  const { readFileSync } = await import('node:fs');
  const textPage = JSON.parse(readFileSync(new URL('../fixtures/petition-enhanced-page14.json', import.meta.url)));
  for (const end of [10, 11]) {
    const output = await copyPetitionSelection(14, 9, end, { textPage });
    assert.match(output, /organizations\.²⁵\n\n\[25\]: Allowing DTC/);
    assert.match(output, /same functions as transfer agents\.$/);
    assert.doesNotMatch(output, /2s|\[5\]:/);
  }
  const plain = await copyPetitionSelection(14, 9, 10, { textPage, markdown: false });
  assert.equal(plain, null);
});


test("repairs flattened OCR words without changing compounds, URLs, or citations", () => {
  const source = "clearing cor-porations and the following securi-ties depositories; regu-lations, self-regulatory, book-entry, co-operate, re-sign, 17Ad-10, https://example.org/cor-porations";
  const expected = "clearing corporations and the following securities depositories; regulations, self-regulatory, book-entry, co-operate, re-sign, 17Ad-10, https://example.org/cor-porations";
  assert.equal(markdownFromRuns([{ text: source }]), expected);
  assert.equal(markdownFromRuns([{ text: source }], { markdown: false }), expected);
  assert.equal(markdownFromRuns([{ text: source }], { reflow: false }), source);
});

test("rejoins wrapped words and retains genuine compound hyphens", () => {
  const runs = [
    { text: "clearing cor-" },
    { text: "porations and securi-", wrapBefore: true },
    { text: "ties in a self-", newLine: true },
    { text: "regulatory system", wrapBefore: true },
  ];
  assert.equal(markdownFromRuns(runs), "clearing corporations and securities in a self-regulatory system");
  assert.equal(markdownFromRuns(runs, { markdown: false }), "clearing corporations and securities in a self-regulatory system");
  assert.equal(markdownFromRuns([{ text: "cor-" }, { text: "porations", newPage: true, newLine: true }]), "cor-\n\nporations");
  assert.equal(markdownFromRuns([{ text: "securi-" }, { text: "ties", newParagraph: true, wrapBefore: true }]), "securi-\n\nties");
  assert.equal(markdownFromRuns([{ text: "cor\u00adporations", italic: true }]), "_corporations_");
  assert.equal(markdownFromRuns([{ text: "cor-", italic: true }, { text: "porations", italic: true, newLine: true }]), "_corporations_");
});

test("marks geometric hyphen wraps only in the same column", () => {
  const line = (str, x, y) => ({ str, width: str.length * 5, height: 10,
    dir: "ltr", transform: [10, 0, 0, 10, x, y] });
  const items = [line("clearing cor-", 80, 200), line("porations", 80, 188)];
  const spans = items.map(() => ({ dataset: {} }));
  markPdfTextStyles({}, { items, styles: {} }, spans);
  assert.equal(spans[1].dataset.markdownWrapBefore, "true");
  assert.equal(spans[1].dataset.markdownSpaceBefore, undefined);
  const other = items.map(() => ({ dataset: {} }));
  markPdfTextStyles({}, { items: [items[0], line("porations", 280, 188)], styles: {} }, other);
  assert.equal(other[1].dataset.markdownWrapBefore, undefined);
});

test("plain copy of flattened untagged OCR is intercepted only when reflow repairs text", () => {
  const page = {};
  const layer = { closest: selector => selector === ".text-layer" ? layer : null };
  const node = { textContent: "clearing cor-porations and securi-ties", parentElement: layer };
  const span = { dataset: { markdownItem: "true" }, closest: () => page };
  const root = { contains: element => element === layer, querySelectorAll: () => [span] };
  const selection = { isCollapsed: false, rangeCount: 1, anchorNode: node, focusNode: node,
    getRangeAt: () => ({ intersectsNode: () => true }) };
  const doc = { createTreeWalker: () => ({ nextNode() {
    if (this.done) return false;
    this.done = true;
    this.currentNode = node;
    return true;
  } }) };
  const oldFilter = globalThis.NodeFilter;
  globalThis.NodeFilter = { SHOW_TEXT: 4 };
  try {
    assert.equal(selectionToMarkdown(root, selection, doc, { markdown: false }), "clearing corporations and securities");
    assert.equal(selectionToMarkdown(root, selection, doc, { markdown: false, reflow: false }), null);
    node.textContent = "a book-entry security";
    assert.equal(selectionToMarkdown(root, selection, doc, { markdown: false }), null);
  } finally {
    if (oldFilter === undefined) delete globalThis.NodeFilter;
    else globalThis.NodeFilter = oldFilter;
  }
});
