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
const cancelButton = document.querySelector("#qr-file-cancel");
const network = document.querySelector("#qr-file-network");
const networkLabel = document.querySelector("#qr-file-network-label");
const NATIVE_HOST = "org.pdfmagic.enhancer";
const MAX_BYTES = 256 * 1024 * 1024;
const CHUNK_BYTES = 256 * 1024;
const saveButton = document.querySelector("#qr-file-save");
const retryButton = document.querySelector("#qr-file-retry");
const copyButton = document.querySelector("#qr-file-copy");
const toolsButton = document.querySelector("#tools-button");
const toolsMenu = document.querySelector("#tools-menu");
const source = new URLSearchParams(window.location.search).get("url");
let generation = 0;
let localFile = null;
let documentUrl;
let activePort;
let shareUrl;
let interfaces = [];

function stopShare() {
  const port = activePort;
  activePort = null;
  if (port) {
    try { port.disconnect(); } catch { /* Already closed. */ }
  }
  shareUrl = null;
  qrGraphic.replaceChildren();
  qrGraphic.hidden = true;
  qrUrl.textContent = "";
  qrUrl.hidden = copyButton.hidden = cancelButton.hidden = true;
}

function connectHost(onEnded = () => {}) {
  const port = chrome.runtime.connectNative(NATIVE_HOST);
  activePort = port;
  let pending;
  let closed = false;
  port.onMessage.addListener(response => {
    if (response?.type === "share-pdf-ended") {
      onEnded(response.state);
      return;
    }
    const request = pending;
    pending = null;
    if (response?.ok) request?.resolve(response);
    else request?.reject(new Error("Local sharing host rejected the request."));
  });
  port.onDisconnect.addListener(() => {
    closed = true;
    pending?.reject(new Error("Local sharing host disconnected."));
    pending = null;
    if (activePort === port && shareUrl) onEnded("ended");
  });
  return message => new Promise((resolve, reject) => {
    if (closed || activePort !== port || pending) {
      reject(new Error("Local sharing connection closed."));
      return;
    }
    pending = { resolve, reject };
    try { port.postMessage(message); }
    catch (error) { pending = null; reject(error); }
  });
}

function isPrivateIPv4(address) {
  if (typeof address !== "string" || !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(address)) return false;
  const octets = address.split(".").map(Number);
  return octets.every(octet => octet <= 255) &&
    (octets[0] === 10 || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
      (octets[0] === 192 && octets[1] === 168));
}

async function discoverNetworks(current) {
  if (!globalThis.chrome?.runtime?.connectNative) {
    setStatus("Local QR requires the PDF Magic native helper. Install or update it in Enhance setup.");
    retryButton.hidden = false;
    return;
  }
  setStatus("Detecting private local networks…");
  try {
    const request = connectHost();
    const response = await request({ action: "share-pdf-interfaces" });
    if (current !== generation || !qrDialog.open) return;
    stopShare();
    interfaces = (Array.isArray(response.interfaces) ? response.interfaces : [])
      .filter(entry => isPrivateIPv4(entry?.address));
    network.replaceChildren();
    for (const entry of interfaces) {
      const option = document.createElement("option");
      option.value = entry.address;
      option.textContent = String(entry.name || "Network") + " · " + entry.address;
      network.append(option);
    }
    network.hidden = networkLabel.hidden = shareButton.hidden = !interfaces.length;
    setStatus(interfaces.length
      ? "Choose the network that your phone is connected to. Sharing starts only when you press Start local QR."
      : "No private IPv4 network is available. Connect both devices to the same Wi-Fi and try again.");
    retryButton.hidden = Boolean(interfaces.length);
  } catch {
    if (current !== generation || !qrDialog.open) return;
    stopShare();
    setStatus("Local QR is unavailable. Install or update the PDF Magic native helper, then try again.");
    retryButton.hidden = false;
  }
}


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
  stopShare();
  interfaces = [];
  network.hidden = networkLabel.hidden = true;
  network.disabled = false;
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
    if (localFile.size > MAX_BYTES) {
      setStatus("Local QR supports PDFs up to 256 MiB. Save a copy instead.");
      return;
    }
    await discoverNetworks(current);
  } catch {
    if (current !== generation || !qrDialog.open) return;
    setStatus("Could not prepare the PDF. Try again after it has loaded.");
    retryButton.hidden = false;
  }
}

function renderLocal() {
  qrTitle.textContent = "Open this PDF on your phone";
  qrHelp.textContent = "Use the same trusted Wi-Fi or local network. This one-time QR opens an unencrypted HTTP download for two minutes. Anyone on that network with the link can download it first. Nothing is uploaded to the internet.";
  void prepareLocalFile();
}

shareButton.addEventListener("click", async () => {
  if (!localFile || activePort || !interfaces.some(entry => entry.address === network.value)) return;
  const current = ++generation;
  const file = localFile;
  const address = network.value;
  shareButton.disabled = network.disabled = true;
  cancelButton.hidden = false;
  setStatus("Preparing a local transfer…");
  try {
    const request = connectHost(state => {
      if (current !== generation || !qrDialog.open) return;
      stopShare();
      shareButton.disabled = network.disabled = false;
      setStatus(state === "downloaded" ? "Download served. This QR has been used." : "Local sharing ended. Start a new QR if needed.");
    });
    await request({ action: "share-pdf-start", byteLength: file.size, address });
    for (let offset = 0; offset < file.size; offset += CHUNK_BYTES) {
      if (current !== generation || !qrDialog.open) return;
      const data = new Uint8Array(await file.slice(offset, offset + CHUNK_BYTES).arrayBuffer());
      let binary = "";
      for (const byte of data) binary += String.fromCharCode(byte);
      await request({ action: "share-pdf-chunk", data: btoa(binary) });
    }
    const result = await request({ action: "share-pdf-finish" });
    if (current !== generation || !qrDialog.open) return;
    const url = new URL(result.url);
    if (url.protocol !== "http:" || url.hostname !== address || !url.port ||
        url.username || url.password || url.search || url.hash || !/^\/[A-Za-z0-9_-]{43}$/.test(url.pathname)) {
      throw new Error("Invalid local transfer address.");
    }
    qrGraphic.innerHTML = encodeQR(url.href, "svg", { border: 4, ecc: "medium" });
    shareUrl = url.href;
    qrGraphic.hidden = false;
    qrUrl.textContent = shareUrl;
    qrUrl.hidden = copyButton.hidden = false;
    setStatus("Scan to download once. Link expires in two minutes; keep this dialog open.");
  } catch {
    if (current !== generation || !qrDialog.open) return;
    stopShare();
    shareButton.disabled = network.disabled = false;
    setStatus("Could not start local sharing. Check the native helper and selected network, then try again.");
  }
});

cancelButton.addEventListener("click", () => {
  generation++;
  stopShare();
  shareButton.disabled = network.disabled = false;
  setStatus("Local sharing stopped. Start a new QR when ready.");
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
    await navigator.clipboard.writeText(shareUrl || documentUrl.url);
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
  qrButton.querySelector("span").textContent = resolved.kind === "remote" ? "QR file URL" : "Local PDF QR";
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

window.addEventListener("pagehide", stopShare);
