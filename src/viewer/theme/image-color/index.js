import "../accent/index.js";

const PRESERVE_IMAGE_COLORS_STORAGE_KEY = "pdf-viewer-preserve-image-colors";
function applyPreference() {
  const stored = localStorage.getItem(PRESERVE_IMAGE_COLORS_STORAGE_KEY);
  document.documentElement.dataset.preserveImageColors = String(stored === null || stored === "true");
}

applyPreference();
window.addEventListener("storage", ({ key }) => {
  if (key === PRESERVE_IMAGE_COLORS_STORAGE_KEY || key === null) applyPreference();
});
