import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const popup = read("src/popup/enhancement.html");
const viewer = read("src/viewer.html");
const settings = read("src/popup/settings.js").replace(/^import .*;\n/, "");

async function setup({ relative = "true", dark = false, failWrite = false } = {}) {
  const dateKey = "pdf-viewer-relative-dates";
  const htmlKey = "pdf-viewer-sec-comment-dark-mode";
  const fields = {
    "#preserve-image-colors": { addEventListener(_, handler) { this.change = handler; } },
    "#copy-tagged-paragraphs": { addEventListener(_, handler) { this.change = handler; } },
    "#copy-as-markdown": { addEventListener(_, handler) { this.change = handler; } },
    "#copy-on-select": { addEventListener(_, handler) { this.change = handler; } },
    "#clickable-references": { addEventListener(_, handler) { this.change = handler; } },
    "#page-tabs-opt-in": { addEventListener(_, handler) { this.change = handler; } },
    "#scrollbar-follows-minimap": { addEventListener(_, handler) { this.change = handler; } },
    "#relative-metadata-dates": { addEventListener(_, handler) { this.change = handler; } },
    "#sec-comment-dark-mode": { disabled: true, addEventListener(_, handler) { this.change = handler; } },
    "#settings-status": { textContent: "" },
  };
  const storage = new Map([[dateKey, relative], [htmlKey, dark]]);
  const browserListeners = [];
  let extensionChanged;
  const context = {
    document: { querySelector: (selector) => fields[selector] },
    window: { addEventListener(_, handler) { browserListeners.push(handler); } },
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    chrome: { storage: {
      onChanged: { addListener(handler) { extensionChanged = handler; } },
      local: {
        async get(key) { return { [key]: storage.get(key) }; },
        async set(values) {
          if (failWrite) throw new Error("Unavailable");
          Object.entries(values).forEach(([key, value]) => storage.set(key, value));
        },
      },
    } },
  };
  await vm.runInNewContext(`(async()=>{ ${settings} })()`, context);
  return { fields, storage, browserChanged: event => browserListeners.forEach(handler => handler(event)), extensionChanged, dateKey, htmlKey };
}

test("Popup owns the settings controls, with no copies in a PDF tools menu", () => {
  for (const id of ["preserve-image-colors", "copy-tagged-paragraphs", "copy-as-markdown", "copy-on-select", "clickable-references", "relative-metadata-dates", "sec-comment-dark-mode", "home-accent-settings", "page-tabs-opt-in", "scrollbar-follows-minimap"]) {
    assert.ok(popup.includes(`id="${id}"`));
    assert.ok(!viewer.includes(`id="${id}"`));
  }
  const manifest = JSON.parse(read("manifest.json"));
  assert.equal(manifest.action.default_popup, "src/popup/enhancement.html");
  assert.equal(manifest.options_ui, undefined);
  assert.match(popup, /<h1><img src="..\/assets\/luna-mark\.png"[^>]*>PDF Viewer<\/h1>/);
  assert.match(popup, /aria-controls="jobs" aria-selected="true">Enhancements<\/button>/);
  assert.doesNotMatch(popup, /<details\b/);
  assert.match(popup, /src="settings.js"/);
});

test("Popup reuses saved date and HTML preferences and reacts to other tabs", async () => {
  const { fields, storage, browserChanged, extensionChanged, dateKey, htmlKey } = await setup();
  assert.equal(fields["#copy-tagged-paragraphs"].checked, true);
  const images = fields["#preserve-image-colors"];
  assert.equal(images.checked, true);
  images.checked = false;
  images.change();
  assert.equal(storage.get("pdf-viewer-preserve-image-colors"), "false");
  assert.equal(fields["#clickable-references"].checked, true);
  assert.equal(fields["#copy-as-markdown"].checked, false);
  assert.equal(fields["#copy-on-select"].checked, false);
  const tabs = fields["#page-tabs-opt-in"];
  tabs.checked = true;
  tabs.change();
  assert.equal(storage.get("pdf-viewer-page-tabs-opt-in"), "true");
  assert.equal(storage.get("pdf-viewer-page-tabs"), "true");
  const scrollbar = fields["#scrollbar-follows-minimap"];
  assert.equal(scrollbar.checked, false);
  scrollbar.checked = true;
  scrollbar.change();
  assert.equal(storage.get("pdf-viewer-scrollbar-follows-minimap"), "true");
  const date = fields["#relative-metadata-dates"];
  const html = fields["#sec-comment-dark-mode"];
  assert.equal(date.checked, true);
  assert.equal(html.checked, false);
  assert.equal(html.disabled, false);

  date.checked = false;
  date.change();
  assert.equal(storage.get(dateKey), "false");
  browserChanged({ key: dateKey, newValue: "true" });
  assert.equal(date.checked, true);

  html.checked = true;
  await html.change();
  assert.equal(storage.get(htmlKey), true);
  extensionChanged({ [htmlKey]: { newValue: false } }, "local");
  assert.equal(html.checked, false);
});

test("HTML preference still defaults on and rolls back a failed save", async () => {
  const { fields, storage, htmlKey } = await setup({ dark: null, failWrite: true });
  const html = fields["#sec-comment-dark-mode"];
  assert.equal(html.checked, true);
  html.checked = false;
  await html.change();
  assert.equal(html.checked, true);
  assert.equal(html.disabled, false);
  assert.equal(storage.get(htmlKey), null);
  assert.match(fields["#settings-status"].textContent, /Could not save/);
});
