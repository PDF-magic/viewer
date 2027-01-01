import encodeQR from "../../../../node_modules/qr/index.js";
import { pdfDocumentSessionReady } from "../../document/session.js";

const qrButton = document.querySelector("#qr-file-url");
const qrDialog = document.querySelector("#qr-file-url-dialog");
const qrCloseButton = document.querySelector("#qr-file-url-close");
const qrTitle = document.querySelector("#qr-file-url-title");
const qrHelp = qrDialog.querySelector(".qr-file-url-help");
const qrGraphic = document.querySelector("#qr-file-url-graphic");
const qrUrl = document.querySelector("#qr-file-url-text");
const qrStatus = document.querySelector("#qr-file-url-status");
const shareButton = document.querySelector("#qr-file-share");
const saveButton = document.querySelector("#qr-file-save");
const retryButton = document.querySelector("#qr-file-retry");
const copyButton = document.querySelector("#qr-file-copy");
const toolsButton = document.querySelector("#tools-button");
const toolsMenu = document.querySelector("#tools-menu");
const source = new URLSearchParams(window.location.search).get("url");
let generation = 0;
let localFile = null;
let documentUrl;

function classifiedDocumentUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return { kind: "remote", url: url.href };
    }
    if (url.protocol === "file:" || url.protocol === "blob:") {
      return { kind: "local", url: url.href };
    }
  } catch {
    // The loaded PDF still supports saving even without a resolvable source URL.
  }
  return { kind: "local", url: null };
}

async function resolveOriginalFileUrl() {
  if (globalThis.chrome?.mimeHandler?.getStreamInfo) {
    try {
      const streamInfo = await chrome.mimeHandler.getStreamInfo();
      if (streamInfo?.originalUrl) return classifiedDocumentUrl(streamInfo.originalUrl);
    } catch {
      // Fall back to the explicit viewer URL below.
    }
  }
  return classifiedDocumentUrl(source);
}

function fileName(fileUrl) {
  try {
    const url = new URL(fileUrl);
    if (url.protocol === "file:") {
      const name = decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() || "");
      if (name) return name;
    }
  } catch {
    // Use a generic filename for sources that don't have a name.
  }
  return "document.pdf";
}

function setStatus(message = "") {
  qrStatus.textContent = message;
  qrStatus.hidden = !message;
}

function resetDialog() {
  generation += 1;
  localFile = null;
  qrGraphic.replaceChildren();
  qrGraphic.hidden = true;
  qrUrl.hidden = true;
  qrUrl.textContent = "";
  for (const button of [shareButton, saveButton, retryButton, copyButton]) {
    button.hidden = true;
    button.disabled = false;
  }
  setStatus();
}

function closeDialog() {
  resetDialog();
  if (qrDialog.open) qrDialog.close();
  toolsButton.focus();
}

function renderRemote(fileUrl) {
  qrTitle.textContent = "Scan file URL";
  qrHelp.textContent = "Open the PDF’s original web address on another device. It may require the same sign-in.";
  qrUrl.textContent = fileUrl;
  qrUrl.hidden = false;
  copyButton.hidden = false;
  try {
    qrGraphic.innerHTML = encodeQR(fileUrl, "svg", { border: 4, ecc: "medium" });
    qrGraphic.hidden = false;
  } catch {
    setStatus("This address is too long for a QR code. Copy the link instead.");
  }
}

async function prepareLocalFile() {
  const current = ++generation;
  localFile = null;
  shareButton.hidden = saveButton.hidden = retryButton.hidden = true;
  setStatus("Preparing the PDF…");
  try {
    const session = await pdfDocumentSessionReady;
    if (!session?.document) throw new Error("PDF unavailable");
    const data = await session.document.getData();
    if (current !== generation || !qrDialog.open) return;
    localFile = new File([data], fileName(documentUrl.url), { type: "application/pdf" });
    saveButton.hidden = false;
    let nativeShare = false;
    try {
      nativeShare = typeof navigator.share === "function" && navigator.canShare?.({ files: [localFile] }) === true;
    } catch {
      // File sharing is not supported by every browser and operating system.
    }
    shareButton.hidden = !nativeShare;
    setStatus(nativeShare ? "" : "File sharing isn’t available in this browser. Save a copy to send using your preferred app.");
  } catch {
    if (current !== generation || !qrDialog.open) return;
    setStatus("Could not prepare the PDF. Try again after it has loaded.");
    retryButton.hidden = false;
  }
}

function renderLocal() {
  qrTitle.textContent = "Share this PDF";
  qrHelp.textContent = "This PDF has no public link to scan. Share the file directly or save a copy. Nothing is uploaded by this viewer.";
  void prepareLocalFile();
}

shareButton.addEventListener("click", async () => {
  if (!localFile) return;
  const current = generation;
  shareButton.disabled = true;
  try {
    // The file was prepared before this click, preserving the user activation
    // required by Web Share. Only the OS share sheet receives the chosen file.
    await navigator.share({ files: [localFile] });
    if (current === generation && qrDialog.open) closeDialog();
  } catch (error) {
    if (current === generation && qrDialog.open) {
      setStatus(error?.name === "AbortError" ? "" : "Could not share the file. Try again or save a copy.");
    }
  } finally {
    if (current === generation) shareButton.disabled = false;
  }
});

saveButton.addEventListener("click", () => {
  if (!localFile) return;
  let blobUrl;
  try {
    blobUrl = URL.createObjectURL(localFile);
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = localFile.name;
    document.body.append(link);
    try { link.click(); } finally { link.remove(); }
    closeDialog();
  } catch {
    setStatus("Could not save a copy. Try again.");
  } finally {
    if (blobUrl) setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  }
});

copyButton.addEventListener("click", async () => {
  const current = generation;
  try {
    await navigator.clipboard.writeText(documentUrl.url);
    if (current === generation && qrDialog.open) setStatus("Link copied.");
  } catch {
    if (current === generation && qrDialog.open) setStatus("Could not copy. Select and copy the address above.");
  }
});

retryButton.addEventListener("click", () => void prepareLocalFile());

qrButton.disabled = true;
void resolveOriginalFileUrl().then((resolved) => {
  documentUrl = resolved;
  qrButton.disabled = false;
  qrButton.querySelector("span").textContent = resolved.kind === "remote" ? "QR file URL" : "Share PDF";
});

qrButton.addEventListener("click", () => {
  if (!documentUrl) return;
  toolsMenu.hidden = true;
  toolsButton.setAttribute("aria-expanded", "false");
  resetDialog();
  qrDialog.showModal();
  if (documentUrl.kind === "remote") renderRemote(documentUrl.url);
  else renderLocal();
});

qrCloseButton.addEventListener("click", closeDialog);
qrDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeDialog();
});
qrDialog.addEventListener("click", (event) => {
  if (event.target === qrDialog) closeDialog();
});
