import { isScannedTextPage } from "../theme/scanned-page-images.js";

const PREVIEW_WIDTH = 768;
const MAX_PREVIEW_PIXELS = 1024 * 1024;
const MAX_PREVIEW_BYTES = 128 * 1024 * 1024;
const PREVIEW_RADIUS = 8;

function entryBytes(entry) {
  return entry.blob.size + (entry.overlayBlob?.size || 0);
}

// Keep encoded images, not canvases or decoded ImageBitmaps. Image-heavy
// documents fall back to an LRU cache rather than consuming unlimited RAM.
export class PreviewCache {
  constructor(maxBytes = MAX_PREVIEW_BYTES, onEvict = () => {}) {
    this.maxBytes = maxBytes;
    this.onEvict = onEvict;
    this.entries = new Map();
    this.bytes = 0;
  }

  get(key) {
    const entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    return entry;
  }

  set(key, entry) {
    if (this.entries.has(key)) this.delete(key);
    if (entryBytes(entry) > this.maxBytes) return;
    this.entries.set(key, entry);
    this.bytes += entryBytes(entry);
    while (this.bytes > this.maxBytes) {
      this.delete(this.entries.keys().next().value);
    }
  }

  delete(key) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.bytes -= entryBytes(entry);
    this.onEvict(key);
  }

  clear() {
    for (const key of this.entries.keys()) this.delete(key);
  }
}

function canvasBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Preview encoding failed")), "image/webp", 0.8);
  });
}

async function encodeCanvas(canvas, targetBytes, createCanvas, alpha = false) {
  let blob = await canvasBlob(canvas);
  let reduced;
  let width = canvas.width;
  try {
    // Adapt preview resolution to the document's page count. Reserve headroom
    // so the complete set usually fits even when individual pages vary in size.
    for (let attempt = 0; blob.size > targetBytes && width > 160 && attempt < 4; attempt += 1) {
      width = Math.max(160, Math.floor(width * Math.min(0.85, Math.sqrt(targetBytes / blob.size) * 0.9)));
      reduced ||= createCanvas();
      reduced.width = width;
      reduced.height = Math.max(1, Math.floor(canvas.height * width / canvas.width));
      reduced.getContext("2d", { alpha }).drawImage(canvas, 0, 0, reduced.width, reduced.height);
      blob = await canvasBlob(reduced);
    }
    return blob;
  } finally {
    if (reduced) { reduced.width = 0; reduced.height = 0; }
  }
}

export class PagePreviews {
  constructor({ pdfDocument, pages, isSharp, waitForForeground,
    yieldToBrowser = () => new Promise((resolve) => setTimeout(resolve, 16)),
    createCanvas = () => document.createElement("canvas"),
    createImage = () => document.createElement("img"),
    createImageOverlay,
    urls = URL, maxBytes = MAX_PREVIEW_BYTES }) {
    Object.assign(this, { pdfDocument, pages, isSharp, waitForForeground, yieldToBrowser, createCanvas, createImage, createImageOverlay, urls });
    this.images = new Map();
    this.cache = new PreviewCache(maxBytes, (pageNumber) => this.hide(pageNumber));
    this.targetBytes = Math.max(4096, Math.floor(maxBytes * 0.85 / pdfDocument.numPages));
    this.pending = new Set();
    this.failed = new Set();
    this.generation = 0;
    this.center = 1;
    this.nextPage = 1;
    this.rotation = 0;
    this.stopped = true;
  }

  start(rotation = 0, center = this.center) {
    this.generation += 1;
    this.stopped = false;
    this.rotation = rotation;
    this.center = center;
    this.nextPage = 1;
    this.pending.clear();
    this.failed.clear();
    this.clearImages();
    this.cache.clear();
    this.update(center);
  }

  nearby(pageNumber) {
    return Math.abs(pageNumber - this.center) <= PREVIEW_RADIUS;
  }

  update(center) {
    this.center = center;
    for (const pageNumber of this.images.keys()) {
      if (!this.nearby(pageNumber) || this.isSharp(pageNumber)) this.hide(pageNumber);
    }
    this.pending.clear();
    for (let distance = 0; distance <= PREVIEW_RADIUS; distance += 1) {
      for (const pageNumber of new Set([center + distance, center - distance])) {
        if (pageNumber < 1 || pageNumber > this.pdfDocument.numPages) continue;
        if (this.cache.entries.has(pageNumber)) this.show(pageNumber);
        else if (!this.failed.has(pageNumber)) this.pending.add(pageNumber);
      }
    }
    this.wakeForegroundWait?.();
    this.pump();
  }

  show(pageNumber) {
    if (this.stopped || !this.nearby(pageNumber) || this.isSharp(pageNumber) || this.images.has(pageNumber)) return;
    const entry = this.cache.get(pageNumber);
    if (!entry) return;
    const image = this.createImage();
    const url = this.urls.createObjectURL(entry.blob);
    image.className = "page-preview";
    image.alt = "";
    image.setAttribute("aria-hidden", "true");
    image.decoding = "async";
    image.src = url;
    const container = this.pages[pageNumber - 1];
    container.style.aspectRatio = `${entry.width} / ${entry.height}`;
    const mounted = { image, url };
    container.append(image);
    if (entry.overlayBlob) {
      const overlay = this.createImage();
      const overlayUrl = this.urls.createObjectURL(entry.overlayBlob);
      overlay.className = "page-image-overlay page-preview-image-overlay";
      overlay.alt = "";
      overlay.setAttribute("aria-hidden", "true");
      overlay.src = overlayUrl;
      mounted.overlay = overlay;
      mounted.overlayUrl = overlayUrl;
      container.append(overlay);
    }
    this.images.set(pageNumber, mounted);
    container.classList.add("previewed");
  }

  hide(pageNumber) {
    const entry = this.images.get(pageNumber);
    if (!entry) return;
    entry.image.removeAttribute("src");
    entry.image.remove();
    this.urls.revokeObjectURL(entry.url);
    if (entry.overlay) {
      entry.overlay.removeAttribute("src");
      entry.overlay.remove();
      this.urls.revokeObjectURL(entry.overlayUrl);
    }
    this.images.delete(pageNumber);
    this.pages[pageNumber - 1].classList.remove("previewed");
  }

  clearImages() {
    for (const pageNumber of this.images.keys()) this.hide(pageNumber);
  }

  stop() {
    this.stopped = true;
    this.generation += 1;
    this.pending.clear();
    this.wakeForegroundWait?.();
    this.clearImages();
    this.cache.clear();
  }

  takeNextPage() {
    while (this.pending.size) {
      const pageNumber = this.pending.values().next().value;
      this.pending.delete(pageNumber);
      if (!this.cache.entries.has(pageNumber) && !this.failed.has(pageNumber)) return pageNumber;
    }
    while (this.nextPage <= this.pdfDocument.numPages) {
      const pageNumber = this.nextPage++;
      if (!this.cache.entries.has(pageNumber) && !this.failed.has(pageNumber)) return pageNumber;
    }
    return undefined;
  }

  pump() {
    if (this.running || this.stopped) return;
    const generation = this.generation;
    this.running = this.preparePages(generation).finally(() => {
      this.running = undefined;
      if (!this.stopped && (generation !== this.generation || this.pending.size)) this.pump();
    });
  }

  async preparePages(generation) {
    while (!this.stopped && generation === this.generation) {
      // Nearby previews must not wait behind the entire sharp render window.
      // Only distant cache warming yields to foreground rendering. Navigation
      // can interrupt that wait so a newly visible window is served immediately.
      await this.yieldToBrowser();
      if (this.stopped || generation !== this.generation) return;
      if (!this.pending.size) {
        try {
          await Promise.race([
            this.waitForForeground(),
            new Promise((resolve) => { this.wakeForegroundWait = resolve; }),
          ]);
        } finally {
          this.wakeForegroundWait = undefined;
        }
        if (this.stopped || generation !== this.generation) return;
      }
      const pageNumber = this.takeNextPage();
      if (pageNumber === undefined) return;
      let page;
      let canvas;
      let overlay;
      try {
        page = await this.pdfDocument.getPage(pageNumber);
        if (this.stopped || generation !== this.generation) return;
        const base = page.getViewport({ scale: 1, rotation: this.rotation });
        const scale = Math.min(PREVIEW_WIDTH / base.width, Math.sqrt(MAX_PREVIEW_PIXELS / (base.width * base.height)));
        const viewport = page.getViewport({ scale, rotation: this.rotation });
        canvas = this.createCanvas();
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        // Record bounds for this rotation, just as the sharp renderer does.
        page.imageCoordinates = null;
        await page.render({ canvasContext: canvas.getContext("2d", { alpha: false }), viewport, recordImages: true }).promise;
        if (this.stopped || generation !== this.generation) return;
        const imageCoordinates = page.imageCoordinates;
        if (this.createImageOverlay && imageCoordinates?.length && !isScannedTextPage(imageCoordinates, canvas)) {
          overlay = this.createImageOverlay(canvas, viewport, imageCoordinates);
        }
        const blob = await encodeCanvas(canvas, overlay ? this.targetBytes / 2 : this.targetBytes, this.createCanvas);
        let overlayBlob;
        if (overlay) {
          // Preserve the transparent mask even if its encoding needs resizing.
          overlayBlob = await encodeCanvas(overlay, this.targetBytes / 2, this.createCanvas, true);
        }
        if (this.stopped || generation !== this.generation) return;
        this.cache.set(pageNumber, { blob, overlayBlob, width: viewport.width, height: viewport.height });
        this.show(pageNumber);
      } catch {
        // One bad page or a failed encoding must not stop preparing the rest.
        if (generation === this.generation) this.failed.add(pageNumber);
      } finally {
        if (canvas) { canvas.width = 0; canvas.height = 0; }
        if (overlay) { overlay.width = 0; overlay.height = 0; }
        page?.cleanup();
      }
    }
  }
}
