import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { installRawMetadataCopy, rawMetadataSections } from "../../src/viewer/document/metadata/raw.js";

const html = readFileSync(new URL("../../src/viewer.html", import.meta.url), "utf8");
const viewer = readFileSync(new URL("../../src/viewer/viewer.js", import.meta.url), "utf8");
test("raw metadata is copied below the formatted metadata cells, without a modal", () => {
  const panel = html.slice(html.indexOf('id="section-metadata"'), html.indexOf('id="section-enhance-pdf"'));
  assert.ok(panel.indexOf('id="copy-raw-metadata"') > panel.indexOf('id="section-metadata-list"'));
  assert.doesNotMatch(html, /id="(?:view-raw-metadata|raw-metadata-dialog)"/);
  assert.match(viewer, /installRawMetadataCopy\(rawSections\)/);
  const init = viewer.slice(viewer.indexOf("async function initializeSectionNavigation()"), viewer.indexOf("function setToolsMenuOpen"));
  assert.ok(init.indexOf("renderPdfMetadata(metadataEntries, rawSections)") < init.indexOf("getOutline()"));
  assert.match(init, /if \(!sectionMetadata.hidden\) sectionNav.hidden = false/);
});
test("copy exports all source sections and reports success or failure", async () => {
  let handler;
  const button = { hidden: true, addEventListener: (event, callback) => {
    assert.equal(event, "click");
    handler = callback;
  } };
  const status = { textContent: "" };
  let copied;
  let fail = false;
  const descriptors = ["document", "navigator"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  try {
    Object.defineProperty(globalThis, "document", { configurable: true, value: {
      querySelector: selector => selector === "#copy-raw-metadata" ? button : status,
    } });
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
      clipboard: { writeText: async value => {
        if (fail) throw new Error("Clipboard denied");
        copied = value;
      } },
    } });
    installRawMetadataCopy([]);
    assert.equal(button.hidden, true);
    assert.equal(handler, undefined);
    const sections = rawMetadataSections({
      info: { Title: " Raw  " },
      metadata: { getAll: () => ({ "dc:title": "XMP" }), getRaw: () => "<xmp>raw</xmp>" },
      contentLength: 22,
    });
    installRawMetadataCopy(sections);
    assert.equal(button.hidden, false);
    await handler();
    assert.equal(copied, sections.map(({ title, text }) => title + "\n" + text).join("\n\n"));
    assert.equal(status.textContent, "Copied!");
    fail = true;
    await handler();
    assert.equal(status.textContent, "Could not copy metadata.");
  } finally {
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});
test("raw view preserves Info values, custom XMP, original XMP XML", () => {
  const xml = "<x:xmpmeta>RAW</x:xmpmeta>";
  const value = rawMetadataSections({
    info: { Title: " Raw  ", CreationDate: "D:20090101000000Z", Custom: 42 },
    metadata: { getAll: () => ({ "dc:title": "XMP", "custom:field": "value" }), getRaw: () => xml },
    contentLength: 22,
  });
  assert.deepEqual(value.map(x => x.title), ["PDF Info dictionary", "XMP parsed fields", "Raw XMP XML", "PDF response metadata"]);
  assert.match(value[0].text, /"Title": " Raw  "/);
  assert.match(value[1].text, /"custom:field"/);
  assert.equal(value[2].text, xml);
});
test("metadata action is absent when there are only PDF.js derived properties", () => {
  assert.deepEqual(rawMetadataSections({ info: { PDFFormatVersion: "1.7", IsLinearized: false }, contentLength: 10 }), []);
  assert.deepEqual(rawMetadataSections(null), []);
});
test("malformed XMP cannot conceal useful PDF Info", () => {
  const result=rawMetadataSections({ info: { Author: "Legacy" }, metadata: { getAll() { throw Error(); }, getRaw() { throw Error(); } } });
  assert.equal(result.length, 1);
  assert.match(result[0].text, /Legacy/);
});
