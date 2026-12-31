import "../viewer/theme/accent/index.js";

const dateKey = "pdf-viewer-relative-dates";
const htmlKey = "pdf-viewer-sec-comment-dark-mode";
const dates = document.querySelector("#relative-metadata-dates");
const darkHtml = document.querySelector("#sec-comment-dark-mode");
const status = document.querySelector("#settings-status");

dates.checked = localStorage.getItem(dateKey) === "true";
dates.addEventListener("change", () => {
  localStorage.setItem(dateKey, String(dates.checked));
});
window.addEventListener("storage", ({ key, newValue }) => {
  if (key === dateKey || key === null) dates.checked = newValue === "true";
});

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
