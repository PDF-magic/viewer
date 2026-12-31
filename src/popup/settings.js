import "../viewer/theme/accent/index.js";

const htmlKey = "pdf-viewer-sec-comment-dark-mode";
const darkHtml = document.querySelector("#sec-comment-dark-mode");
const status = document.querySelector("#settings-status");

const localPreferences = [
  ["#relative-metadata-dates", "pdf-viewer-relative-dates"],
  ["#scrollbar-follows-minimap", "pdf-viewer-scrollbar-follows-minimap"],
];

for (const [selector, key] of localPreferences) {
  const checkbox = document.querySelector(selector);
  checkbox.checked = localStorage.getItem(key) === "true";
  checkbox.addEventListener("change", () => {
    localStorage.setItem(key, String(checkbox.checked));
  });
  window.addEventListener("storage", (event) => {
    if (event.key === key || event.key === null) checkbox.checked = event.newValue === "true";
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
