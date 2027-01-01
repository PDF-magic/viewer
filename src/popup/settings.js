import "../viewer/theme/accent/index.js";

const htmlKey = "pdf-viewer-sec-comment-dark-mode";
const darkHtml = document.querySelector("#sec-comment-dark-mode");
const status = document.querySelector("#settings-status");

const localPreferences = [
  ["#preserve-image-colors", "pdf-viewer-preserve-image-colors", true],
  ["#copy-tagged-paragraphs", "pdf-viewer-copy-tagged-paragraphs", true],
  ["#copy-as-markdown", "pdf-viewer-copy-as-markdown", false],
  ["#copy-on-select", "pdf-viewer-copy-on-select", false],
  ["#clickable-references", "pdf-viewer-clickable-references", true],
  ["#relative-metadata-dates", "pdf-viewer-relative-dates"],
  ["#page-tabs-opt-in", "pdf-viewer-page-tabs-opt-in"],
  ["#scrollbar-follows-minimap", "pdf-viewer-scrollbar-follows-minimap"],
];

for (const [selector, key, defaultOn = false] of localPreferences) {
  const checkbox = document.querySelector(selector);
  const saved = localStorage.getItem(key);
  checkbox.checked = saved === "true" || (saved === null && defaultOn) ||
    (selector === "#page-tabs-opt-in" && saved === null && localStorage.getItem("pdf-viewer-page-tabs") === "true");
  checkbox.addEventListener("change", () => {
    if (selector === "#page-tabs-opt-in") {
      localStorage.setItem("pdf-viewer-page-tabs", String(checkbox.checked));
    }
    localStorage.setItem(key, String(checkbox.checked));
  });
  window.addEventListener("storage", (event) => {
    if (event.key === key || event.key === null) checkbox.checked = event.newValue === "true" || (event.newValue === null && defaultOn);
  });
}

function applyHtmlPreference(value) {
  darkHtml.checked = value !== false;
}
await chrome.storage.local.get(htmlKey).then((stored) => {
  applyHtmlPreference(stored[htmlKey]);
  darkHtml.disabled = false;
}, () => {
  status.textContent = "Could not load HTML darkening preference.";
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes[htmlKey]) {
    applyHtmlPreference(changes[htmlKey].newValue);
  }
});

darkHtml.addEventListener("change", async () => {
  const previous = !darkHtml.checked;
  darkHtml.disabled = true;
  try {
    await chrome.storage.local.set({ [htmlKey]: darkHtml.checked });
    status.textContent = "";
  } catch {
    darkHtml.checked = previous;
    status.textContent = "Could not save HTML darkening preference.";
  } finally {
    darkHtml.disabled = false;
  }
});
