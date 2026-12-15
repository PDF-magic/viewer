// Preserve source metadata separately from the viewer's formatted Sections for clipboard export.
const DERIVED_KEYS = new Set([
  "PDFFormatVersion", "Language", "EncryptFilterName", "IsLinearized",
  "IsAcroFormPresent", "IsXFAPresent", "IsCollectionPresent", "IsSignaturesPresent"
]);
function serialize(value) {
  const seen = new WeakSet();
  return JSON.stringify(value, (_key, v) => {
    if (typeof v === "bigint") return String(v);
    if (v && typeof v === "object") {
      if (seen.has(v)) return "[Circular]";
      seen.add(v);
    }
    return v;
  }, 2);
}
export function rawMetadataSections(payload) {
  if (!payload) return [];
  const info = payload.info && typeof payload.info === "object" ? payload.info : {};
  let parsed, xml;
  try { parsed = payload.metadata?.getAll?.(); } catch { /* unreadable XMP */ }
  try { xml = payload.metadata?.getRaw?.(); } catch { /* unreadable XMP */ }
  const hasActualInfo = Object.entries(info).some(([key,v]) =>
    !DERIVED_KEYS.has(key) && v !== null && v !== undefined && v !== "");
  const hasXmp = Boolean((parsed && Object.keys(parsed).length) || (typeof xml === "string" && xml.length));
  if (!hasActualInfo && !hasXmp) return [];
  const sections = [];
  if (Object.keys(info).length) sections.push({ title: "PDF Info dictionary", text: serialize(info) });
  if (parsed && Object.keys(parsed).length) sections.push({ title: "XMP parsed fields", text: serialize(parsed) });
  if (typeof xml === "string" && xml.length) sections.push({ title: "Raw XMP XML", text: xml });
  const response = {};
  if (payload.contentDispositionFilename != null) response.contentDispositionFilename = payload.contentDispositionFilename;
  if (payload.contentLength != null) response.contentLength = payload.contentLength;
  if (Object.keys(response).length) sections.push({ title: "PDF response metadata", text: serialize(response) });
  return sections;
}
export function installRawMetadataCopy(sections) {
  const button = document.querySelector("#copy-raw-metadata");
  const status = document.querySelector("#raw-metadata-status");
  if (!button || !status) return;
  button.hidden = sections.length === 0;
  if (button.hidden) return;
  const text = sections.map(({ title, text }) => title + "\n" + text).join("\n\n");
  button.addEventListener("click", async () => {
    status.textContent = "";
    try {
      await navigator.clipboard.writeText(text);
      status.textContent = "Copied!";
    } catch {
      status.textContent = "Could not copy metadata.";
    }
  });
}
