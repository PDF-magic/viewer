import { pdfDocumentSessionReady } from "../../document/session.js";
import {
  createThumbnailCacheKey,
  readThumbnailCache,
  writeThumbnailCache,
} from "./cache.js";

const viewer = document.querySelector("#viewer");
const minimapShell = document.querySelector("#minimap-shell");
const minimap = document.querySelector("#minimap");
const minimapPages = document.querySelector("#minimap-pages");
const minimapViewport = document.querySelector("#minimap-viewport");
const rotateLeftButton = document.querySelector("#rotate-left");
const rotateRightButton = document.querySelector("#rotate-right");
const minimapModeButton = document.querySelector("#minimap-mode");
const minimapModeIcon = document.querySelector("#minimap-mode-icon");
const minimapSwapSideButton = document.querySelector("#minimap-swap-side");
const minimapCollapseButton = document.querySelector("#minimap-collapse");
const minimapPageTabsButton = document.querySelector("#minimap-page-tabs-toggle");
const pageTabsOptIn = document.querySelector("#page-tabs-opt-in");
const scrollbarFollowsMinimap = document.querySelector("#scrollbar-follows-minimap");
const leftScrollbar = document.querySelector("#left-scrollbar");

const MINIMAP_STORAGE_KEY = "pdf-viewer-show-minimap";
const MINIMAP_MODE_STORAGE_KEY = "pdf-viewer-minimap-mode";
const MINIMAP_SIDE_STORAGE_KEY = "pdf-viewer-minimap-side";
const MINIMAP_COLLAPSED_STORAGE_KEY = "pdf-viewer-minimap-collapsed";
const SCROLLBAR_FOLLOWS_MINIMAP_STORAGE_KEY = "pdf-viewer-scrollbar-follows-minimap";
const PAGE_TABS_STORAGE_KEY = "pdf-viewer-page-tabs";
const PAGE_TABS_OPT_IN_STORAGE_KEY = "pdf-viewer-page-tabs-opt-in";
const MINIMAP_RENDER_CONCURRENCY = 4;
const MINIMAP_WHEEL_TRACK_SCALE = 0.55;
const MINIMAP_WHEEL_EASE = 0.32;
const MINIMAP_WHEEL_SNAP_THRESHOLD = 0.5;
const MINIMAP_THUMBNAIL_WIDTH = 80;
const MINIMAP_THUMBNAIL_RENDER_WIDTH = 50;
const MINIMAP_STRIP_MAX_HEIGHT = 32767;
const MINIMAP_LOCAL_CACHE_LIMIT = 32;
const WHEEL_LINE_HEIGHT = 16;
let syncFrame;
let syncLayoutPending = true;
let geometryReady = false;
let minimapTiles = [];
let minimapTrackHeight = 0;
let minimapDisplayMode = "overview";
let syncedScrollbarTop = 0;
let documentScrollRange;
let wheelFrame;
let wheelTarget;
let dragging = false;
let dragPointerId = null;
let dragOffset = 0;
let viewportHeight = 18;
let mapHeight = 0;
let mapOffset = 0;
let thumbnailDocument;
let thumbnailFingerprint;
let thumbnailGeneration = 0;
let thumbnailLoadGeneration = 0;
let thumbnailRotation = 0;
let thumbnailPreparationStarted = false;
let thumbnailPreparationCancel;
const localThumbnails = new Map();
let localThumbnailTargets = [];
let localThumbnailRenderWidth = 0;
let localThumbnailRendering = false;

function clamp(value, minimum, maximum) {
  return Math.min(Math.max(value, minimum), maximum);
}

function minimapEnabled() {
  return !document.documentElement.classList.contains("minimap-disabled");
}

function minimapCollapsed() {
  return document.documentElement.classList.contains("minimap-collapsed");
}

function pageTabsEnabled() {
  return document.documentElement.classList.contains("minimap-page-tabs");
}

function notifyPageTabsVisibility() {
  window.dispatchEvent(new CustomEvent("pdf-viewer-page-tabs-mode-change", {
    detail: { enabled: pageTabsEnabled() },
  }));
}

function minimapMode() {
  return document.documentElement.classList.contains("minimap-local") ? "local" : "overview";
}

function localMinimapActive() {
  return minimapMode() === "local" ||
    document.documentElement.classList.contains("minimap-local-active");
}

function setMinimapAccessibility() {
  const interactive = minimapEnabled() && !minimapCollapsed() && !pageTabsEnabled();
  minimap.setAttribute("aria-hidden", String(!interactive));
  minimap.tabIndex = interactive ? 0 : -1;
  minimapShell?.setAttribute("data-collapsed", String(minimapCollapsed()));
}

function updateMinimapLayout(update) {
  // Keep the same point on the page at the viewport center as its width changes.
  const viewportY = window.innerHeight / 2;
  const pages = Array.from(viewer.querySelectorAll(".page"));
  const page = pages.find((element) => {
    const rect = element.getBoundingClientRect();
    return rect.top + rect.height > viewportY;
  }) || pages.at(-1);
  const rect = page?.getBoundingClientRect();
  const anchor = rect?.height > 0
    ? { page, ratio: (viewportY - rect.top) / rect.height, viewportY }
    : null;

  update();
  window.dispatchEvent(new CustomEvent("pdf-viewer-minimap-layout-change", { detail: anchor }));
}

function setMinimapEnabled(enabled) {
  updateMinimapLayout(() => {
    document.documentElement.classList.toggle("minimap-disabled", !enabled);
  });
  setMinimapAccessibility();
  if (pageTabsEnabled()) notifyPageTabsVisibility();

  if (!enabled) {
    cancelWheelScroll();
  } else if (!minimapCollapsed()) {
    scheduleSync();
  }
}

function setMinimapMode(mode, persist = true) {
  cancelWheelScroll();
  const local = mode === "local";
  document.documentElement.classList.toggle("minimap-local", local);
  minimapModeButton?.setAttribute("aria-pressed", String(local));
  if (minimapModeIcon) {
    minimapModeIcon.textContent = local ? "☷" : "▥";
  }
  if (minimapModeButton) {
    const label = local ? "Use full-document minimap" : "Use local page navigator";
    minimapModeButton.setAttribute("aria-label", label);
    minimapModeButton.title = label;
  }

  if (persist) {
    localStorage.setItem(MINIMAP_MODE_STORAGE_KEY, local ? "local" : "overview");
  }

  scheduleSync();
}

function setPageTabsEnabled(enabled, persist = true) {
  const previouslyEnabled = pageTabsEnabled();
  if (previouslyEnabled !== enabled) {
    updateMinimapLayout(() => {
      document.documentElement.classList.toggle("minimap-page-tabs", enabled);
    });
  }
  const label = enabled ? "Use thumbnail minimap" : "Use numbered page tabs";
  minimapPageTabsButton?.setAttribute("aria-pressed", String(enabled));
  minimapPageTabsButton?.setAttribute("aria-label", label);
  if (minimapPageTabsButton) minimapPageTabsButton.title = label;
  setMinimapAccessibility();

  if (persist) localStorage.setItem(PAGE_TABS_STORAGE_KEY, String(enabled));
  if (enabled) cancelScheduledThumbnailPreparation();
  else {
    scheduleThumbnailPreparation();
    scheduleSync();
  }
  if (previouslyEnabled !== enabled) notifyPageTabsVisibility();
}

function setPageTabsOptIn(enabled, persist = true) {
  pageTabsOptIn.checked = enabled;
  if (minimapPageTabsButton) minimapPageTabsButton.hidden = !enabled;

  if (persist) {
    localStorage.setItem(PAGE_TABS_OPT_IN_STORAGE_KEY, String(enabled));
    if (enabled && minimapCollapsed()) setMinimapCollapsed(false);
    setPageTabsEnabled(enabled);
  }
}

function setMinimapSide(side, persist = true) {
  const left = side === "left";
  updateMinimapLayout(() => {
    document.documentElement.classList.toggle("minimap-left", left);
  });
  if (minimapSwapSideButton) {
    const label = left ? "Move page navigation to the right" : "Move page navigation to the left";
    minimapSwapSideButton.setAttribute("aria-label", label);
    minimapSwapSideButton.title = label;
  }

  if (persist) {
    localStorage.setItem(MINIMAP_SIDE_STORAGE_KEY, left ? "left" : "right");
  }

  scheduleSync();
}

function setMinimapCollapsed(collapsed, persist = true) {
  if (collapsed) cancelWheelScroll();
  updateMinimapLayout(() => {
    document.documentElement.classList.toggle("minimap-collapsed", collapsed);
  });
  if (minimapCollapseButton) {
    const label = collapsed ? "Expand page navigation" : "Collapse page navigation";
    minimapCollapseButton.setAttribute("aria-label", label);
    minimapCollapseButton.setAttribute("aria-expanded", String(!collapsed));
    minimapCollapseButton.title = label;
  }
  setMinimapAccessibility();
  if (pageTabsEnabled()) notifyPageTabsVisibility();

  if (persist) {
    localStorage.setItem(MINIMAP_COLLAPSED_STORAGE_KEY, String(collapsed));
  }

  if (!collapsed) {
    scheduleSync();
  }
}

function setScrollbarFollowsMinimap(enabled, persist = true) {
  scrollbarFollowsMinimap.checked = enabled;
  updateMinimapLayout(() => {
    document.documentElement.classList.toggle("scrollbar-follows-minimap", enabled);
  });
  if (persist) {
    localStorage.setItem(SCROLLBAR_FOLLOWS_MINIMAP_STORAGE_KEY, String(enabled));
  }
}

function syncLeftScrollbar() {
  if (!leftScrollbar?.offsetWidth) return;

  const scroller = document.scrollingElement;
  const range = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  if (documentScrollRange !== range) {
    leftScrollbar.style.setProperty("--document-scroll-range", `${range}px`);
    documentScrollRange = range;
  }
  leftScrollbar.scrollTop = window.scrollY;
  syncedScrollbarTop = leftScrollbar.scrollTop;
}

function scheduleSync(layoutChanged = true) {
  if (layoutChanged) {
    syncLayoutPending = true;
  }
  if (!minimapEnabled() || syncFrame || dragging) {
    return;
  }

  syncFrame = requestAnimationFrame(() => {
    syncFrame = undefined;
    if (dragging) {
      return;
    }
    if (syncLayoutPending || !geometryReady) {
      syncMinimap();
    } else {
      syncMinimapPosition();
    }
  });
}

function ensureTiles(pages) {
  const existingTiles = Array.from(minimapPages.querySelectorAll(".minimap-page"));
  if (existingTiles.length === pages.length) {
    return existingTiles;
  }

  const fragment = document.createDocumentFragment();
  const tiles = pages.map((page) => {
    const tile = document.createElement("div");
    tile.className = "minimap-page";
    tile.dataset.page = page.dataset.page || "";
    fragment.append(tile);
    return tile;
  });

  minimapPages.replaceChildren(fragment);
  return tiles;
}

function documentMetrics() {
  const visibleHeight = document.documentElement.clientHeight || window.innerHeight;
  const documentHeight = Math.max(document.documentElement.scrollHeight, visibleHeight, 1);
  return { documentHeight, scrollMaximum: documentHeight - visibleHeight, visibleHeight };
}

function viewportTopFromScrollPosition() {
  const { scrollMaximum } = documentMetrics();
  const viewportTravel = Math.max(mapHeight - viewportHeight, 0);
  const scrollRatio = scrollMaximum > 0 ? window.scrollY / scrollMaximum : 0;
  return clamp(scrollRatio, 0, 1) * viewportTravel;
}

function syncMinimap() {
  if (!minimap || minimap.clientHeight === 0 || minimapCollapsed()) {
    return;
  }

  const pages = Array.from(viewer.querySelectorAll(".page"));
  const tiles = ensureTiles(pages);
  const trackHeight = minimap.clientHeight;

  const pageWidth = pages[0]?.getBoundingClientRect().width || 1;
  const thumbnailWidth = tiles[0]?.clientWidth || MINIMAP_THUMBNAIL_WIDTH;
  const widthScale = thumbnailWidth / pageWidth;
  const widthScaledHeights = pages.map((page) => page.getBoundingClientRect().height * widthScale);
  const widthScaledHeight = widthScaledHeights.reduce((total, height) => total + height, 0);
  const selectedMode = minimapMode();
  // A document that already fits the rail is a full overview at its
  // natural proportions. Use the bounded, display-density per-page
  // thumbnails without changing the selected mode or its saved preference.
  const fitsTrack = widthScaledHeight > 0 && widthScaledHeight <= trackHeight;
  const sharpenShortOverview = selectedMode === "overview" && fitsTrack;
  document.documentElement.classList.toggle("minimap-local-active", sharpenShortOverview);
  const displayMode = sharpenShortOverview ? "local" : selectedMode;
  const heightCompression =
    displayMode === "overview" && widthScaledHeight > trackHeight
      ? trackHeight / widthScaledHeight
      : 1;
  const scale = widthScale * heightCompression;
  const tileHeights = pages.map((page) => page.getBoundingClientRect().height * scale);
  const contentHeight = tileHeights.reduce((total, height) => total + height, 0);
  mapHeight = displayMode === "overview" ? Math.min(trackHeight, contentHeight) : contentHeight;
  minimap.style.setProperty("--minimap-content-height", `${Math.min(mapHeight, trackHeight)}px`);
  minimap.style.setProperty("--minimap-tail-fade-height", `${tileHeights.at(-1) || 0}px`);

  // Clip the full thumbnail strip before moving it through the visible track.
  minimapPages.style.height = `${mapHeight}px`;
  const strip = minimapPages.querySelector(".minimap-strip");
  if (strip) {
    strip.style.height = `${mapHeight}px`;
  }

  let packedTop = 0;
  pages.forEach((page, index) => {
    const tile = tiles[index];
    const tileHeight = tileHeights[index];

    tile.style.top = `${packedTop}px`;
    tile.style.height = `${tileHeight}px`;
    packedTop += tileHeight;
  });

  viewportHeight = Math.min(
    Math.max(mapHeight, 0),
    Math.max(18, documentMetrics().visibleHeight * scale),
  );
  minimapTiles = tiles;
  minimapTrackHeight = trackHeight;
  minimapDisplayMode = displayMode;
  syncLayoutPending = false;
  geometryReady = true;
  syncMinimapPosition();
}

// Scrolling moves only the viewport: page geometry and tiles change on resize,
// zoom, rotation or DOM updates, not on every wheel-animation frame.
function syncMinimapPosition() {
  if (!geometryReady || !minimapEnabled() || minimapCollapsed()) {
    return;
  }

  const { scrollMaximum } = documentMetrics();
  const scrollRatio = scrollMaximum > 0 ? clamp(window.scrollY / scrollMaximum, 0, 1) : 0;
  const viewportTravel = Math.max(mapHeight - viewportHeight, 0);
  const viewportTop = scrollRatio * viewportTravel;
  const mapTravel = Math.max(mapHeight - minimapTrackHeight, 0);
  mapOffset =
    minimapDisplayMode === "local"
      ? clamp(viewportTop + viewportHeight / 2 - minimapTrackHeight / 2, 0, mapTravel)
      : 0;

  minimapPages.style.transform = `translateY(${-mapOffset}px)`;
  minimapViewport.style.top = `${viewportTop - mapOffset}px`;
  minimapViewport.style.height = `${viewportHeight}px`;
  minimap.setAttribute("aria-valuemax", String(Math.round(scrollMaximum)));
  minimap.setAttribute("aria-valuenow", String(Math.round(window.scrollY)));
  updateLocalThumbnails(minimapTiles, minimapTrackHeight);
}

function clearLocalThumbnails() {
  for (const canvas of localThumbnails.values()) {
    canvas.remove();
    canvas.width = canvas.height = 0;
  }
  localThumbnails.clear();
  localThumbnailTargets = [];
}

function updateLocalThumbnails(tiles, trackHeight) {
  if (!localMinimapActive() || !thumbnailDocument) {
    localThumbnailTargets = [];
    return;
  }

  const renderWidth = Math.ceil(
    (tiles[0]?.clientWidth || MINIMAP_THUMBNAIL_WIDTH) * clamp(window.devicePixelRatio || 1, 1, 3),
  );
  if (renderWidth !== localThumbnailRenderWidth) {
    clearLocalThumbnails();
    localThumbnailRenderWidth = renderWidth;
  }

  // Only sharpen the visible pages and one track of overscan on either side.
  localThumbnailTargets = tiles.flatMap((tile, index) => {
    const top = parseFloat(tile.style.top);
    const bottom = top + parseFloat(tile.style.height);
    return bottom >= mapOffset - trackHeight && top <= mapOffset + trackHeight * 2
      ? [{ pageNumber: index + 1, tile }]
      : [];
  }).sort((a, b) => {
    const center = mapOffset + trackHeight / 2;
    const distance = ({ tile }) => Math.abs(parseFloat(tile.style.top) + parseFloat(tile.style.height) / 2 - center);
    return distance(a) - distance(b);
  }).slice(0, MINIMAP_LOCAL_CACHE_LIMIT);
  for (const { pageNumber } of localThumbnailTargets) {
    const cached = localThumbnails.get(pageNumber);
    if (cached) {
      localThumbnails.delete(pageNumber);
      localThumbnails.set(pageNumber, cached);
    }
  }
  void renderLocalThumbnails();
}

async function renderLocalThumbnails() {
  if (localThumbnailRendering) {
    return;
  }
  localThumbnailRendering = true;
  try {
    while (thumbnailDocument && minimapEnabled() && !minimapCollapsed() && localMinimapActive()) {
      const target = localThumbnailTargets.find(({ pageNumber }) => !localThumbnails.has(pageNumber));
      if (!target) {
        break;
      }
      const generation = thumbnailGeneration;
      const width = localThumbnailRenderWidth;
      const canvas = await renderThumbnail(target.pageNumber, generation, width);
      if (!canvas || generation !== thumbnailGeneration || width !== localThumbnailRenderWidth ||
          !localThumbnailTargets.some(({ tile }) => tile === target.tile)) {
        if (canvas) {
          canvas.width = canvas.height = 0;
        }
        continue;
      }
      canvas.className = "minimap-local-thumbnail";
      target.tile.append(canvas);
      localThumbnails.set(target.pageNumber, canvas);
      while (localThumbnails.size > MINIMAP_LOCAL_CACHE_LIMIT) {
        const oldest = localThumbnails.keys().next().value;
        const evicted = localThumbnails.get(oldest);
        evicted.remove();
        evicted.width = evicted.height = 0;
        localThumbnails.delete(oldest);
      }
      await yieldToBrowser();
    }
  } catch {
    // Keep the overview strip as a fallback if a local preview cannot render.
  } finally {
    localThumbnailRendering = false;
  }
}

function waitForPageElements(expectedCount) {
  if (viewer.querySelectorAll(".page").length === expectedCount) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      if (viewer.querySelectorAll(".page").length !== expectedCount) {
        return;
      }

      observer.disconnect();
      resolve();
    });

    observer.observe(viewer, { childList: true });
  });
}

function yieldToBrowser() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function finishMinimapPreparation() {
  const root = document.documentElement;
  root.classList.add("minimap-ready");
  requestAnimationFrame(() => root.classList.toggle("minimap-preparing", false));
}

async function loadThumbnailDocument(loadGeneration) {
  const session = await pdfDocumentSessionReady;
  if (!session) {
    return;
  }

  if (loadGeneration !== thumbnailLoadGeneration || !minimapEnabled()) {
    return;
  }

  thumbnailDocument = session.document;
  thumbnailFingerprint = session.fingerprint;
  const generation = ++thumbnailGeneration;
  const cachedStripPromise = restoreCachedThumbnailStrip(generation);
  await waitForPageElements(thumbnailDocument.numPages);
  if (loadGeneration !== thumbnailLoadGeneration || !minimapEnabled()) {
    return;
  }
  scheduleSync();
  await renderAllThumbnails(generation, cachedStripPromise);
}

async function renderThumbnail(pageNumber, generation, renderWidth = MINIMAP_THUMBNAIL_RENDER_WIDTH) {
  const page = await thumbnailDocument.getPage(pageNumber);
  if (generation !== thumbnailGeneration) {
    page.cleanup();
    return null;
  }

  const baseViewport = page.getViewport({ scale: 1, rotation: thumbnailRotation });
  const viewport = page.getViewport({
    scale: renderWidth / Math.max(baseViewport.width, 1),
    rotation: thumbnailRotation,
  });
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { alpha: false });
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));

  try {
    await page.render({ canvasContext: context, viewport }).promise;
  } catch {
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
  }

  page.cleanup();
  if (generation !== thumbnailGeneration) {
    canvas.width = canvas.height = 0;
    return null;
  }
  return canvas;
}

function cacheKey() {
  return thumbnailFingerprint
    ? createThumbnailCacheKey(thumbnailFingerprint, thumbnailRotation, MINIMAP_THUMBNAIL_RENDER_WIDTH)
    : null;
}

function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => blob ? resolve(blob) : reject(new Error("Could not encode minimap thumbnail")),
      "image/png",
    );
  });
}

async function canvasFromBlob(blob) {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { alpha: false });
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas;
}

function composeThumbnailStrip(thumbnails) {
  const sourceHeight = thumbnails.reduce((total, thumbnail) => total + thumbnail.height, 0);
  const heightScale = Math.min(1, MINIMAP_STRIP_MAX_HEIGHT / Math.max(sourceHeight, 1));
  const strip = document.createElement("canvas");
  const context = strip.getContext("2d", { alpha: false });
  strip.className = "minimap-strip";
  strip.width = MINIMAP_THUMBNAIL_RENDER_WIDTH;
  strip.height = Math.max(1, Math.round(sourceHeight * heightScale));
  context.fillStyle = "#fff";
  context.fillRect(0, 0, strip.width, strip.height);

  let sourceTop = 0;
  thumbnails.forEach((thumbnail) => {
    const top = Math.round(sourceTop * heightScale);
    sourceTop += thumbnail.height;
    const bottom = Math.round(sourceTop * heightScale);
    context.drawImage(thumbnail, 0, top, strip.width, Math.max(1, bottom - top));
  });
  return strip;
}

function attachThumbnailStrip(strip) {
  minimapPages.querySelector(".minimap-strip")?.remove();
  minimapPages.append(strip);
  strip.style.height = `${mapHeight}px`;
}

async function restoreCachedThumbnailStrip(generation) {
  const key = cacheKey();
  if (!key) {
    return null;
  }

  try {
    const blob = await readThumbnailCache(key, thumbnailDocument.numPages);
    if (!blob || generation !== thumbnailGeneration) {
      return null;
    }
    const strip = await canvasFromBlob(blob);
    strip.className = "minimap-strip";
    return strip;
  } catch {
    return null;
  }
}

async function cacheThumbnailStrip(strip) {
  const key = cacheKey();
  if (!key) {
    return;
  }

  try {
    const blob = await canvasToBlob(strip);
    await writeThumbnailCache(key, blob, thumbnailDocument.numPages);
  } catch {
    // Persistent caching is an optimization; rendering remains usable without it.
  }
}

async function renderAllThumbnails(preparedGeneration, preparedCachedStrip) {
  if (!thumbnailDocument || !minimapEnabled()) {
    return;
  }

  const generation = preparedGeneration ?? ++thumbnailGeneration;
  const pages = Array.from(viewer.querySelectorAll(".page"));
  if (pages.length !== thumbnailDocument.numPages) {
    return;
  }

  const tiles = ensureTiles(pages);
  const cachedStrip = await (
    preparedCachedStrip ?? restoreCachedThumbnailStrip(generation)
  );
  if (generation !== thumbnailGeneration || !minimapEnabled()) {
    return;
  }
  if (cachedStrip && generation === thumbnailGeneration) {
    attachThumbnailStrip(cachedStrip);
    scheduleSync();
    return;
  }

  const thumbnails = new Array(thumbnailDocument.numPages);
  let nextPageNumber = 1;

  // Render several thumbnails concurrently, but keep them off-DOM until the
  // complete minimap can appear with the document.
  async function renderNextThumbnail() {
    while (nextPageNumber <= thumbnailDocument.numPages) {
      const pageNumber = nextPageNumber;
      nextPageNumber += 1;
      const canvas = await renderThumbnail(pageNumber, generation);
      if (!canvas || generation !== thumbnailGeneration) {
        if (canvas) canvas.width = canvas.height = 0;
        return;
      }

      thumbnails[pageNumber - 1] = canvas;
      await yieldToBrowser();
    }
  }

  try {
    // Wait for every worker before releasing its temporary surfaces, including
    // when one page fails while other thumbnail renders are still in flight.
    const results = await Promise.allSettled(
      Array.from(
        { length: Math.min(MINIMAP_RENDER_CONCURRENCY, thumbnailDocument.numPages) },
        () => renderNextThumbnail(),
      ),
    );
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
    if (generation !== thumbnailGeneration) return;

    const strip = composeThumbnailStrip(thumbnails);
    attachThumbnailStrip(strip);
    scheduleSync();
    void cacheThumbnailStrip(strip);
  } finally {
    for (const canvas of thumbnails) {
      if (canvas) canvas.width = canvas.height = 0;
    }
  }
}

function cancelScheduledThumbnailPreparation() {
  thumbnailPreparationCancel?.();
  thumbnailPreparationCancel = undefined;
}

function scheduleThumbnailPreparation() {
  if (
    !document.documentElement.classList.contains("document-ready") ||
    thumbnailPreparationStarted ||
    thumbnailPreparationCancel ||
    !minimapEnabled() ||
    pageTabsEnabled() ||
    window.innerWidth <= 700
  ) {
    return;
  }

  const root = document.documentElement;
  root.classList.add("minimap-preparing");
  root.classList.toggle("minimap-ready", false);

  const start = () => {
    thumbnailPreparationCancel = undefined;
    startThumbnailPreparation();
  };

  if (typeof window.requestIdleCallback === "function") {
    const handle = window.requestIdleCallback(start, { timeout: 1200 });
    thumbnailPreparationCancel = () => window.cancelIdleCallback?.(handle);
  } else {
    const handle = setTimeout(start, 0);
    thumbnailPreparationCancel = () => clearTimeout(handle);
  }
}

function startThumbnailPreparation() {
  if (thumbnailPreparationStarted || !minimapEnabled() || pageTabsEnabled() || window.innerWidth <= 700) {
    return;
  }

  thumbnailPreparationStarted = true;
  const loadGeneration = ++thumbnailLoadGeneration;
  void loadThumbnailDocument(loadGeneration)
    .catch(() => {
      if (loadGeneration === thumbnailLoadGeneration) {
        thumbnailPreparationStarted = false;
      }
    })
    .finally(finishMinimapPreparation);
}

function stopThumbnailPreparation() {
  cancelScheduledThumbnailPreparation();
  thumbnailLoadGeneration += 1;
  thumbnailGeneration += 1;
  clearLocalThumbnails();
  thumbnailPreparationStarted = false;
  minimapPages.replaceChildren();
  thumbnailDocument = undefined;
  thumbnailFingerprint = undefined;
  document.documentElement.classList.toggle("minimap-preparing", false);
}

function rerenderThumbnails(delta) {
  thumbnailRotation = (thumbnailRotation + delta + 360) % 360;
  clearLocalThumbnails();
  if (thumbnailDocument) {
    void renderAllThumbnails();
    scheduleSync();
  }
}

function scrollFromViewportTop(viewportTop) {
  const { scrollMaximum } = documentMetrics();
  const viewportTravel = Math.max(mapHeight - viewportHeight, 0);
  const ratio = viewportTravel > 0 ? clamp(viewportTop / viewportTravel, 0, 1) : 0;
  window.scrollTo({ top: ratio * scrollMaximum, behavior: "instant" });
}

function cancelWheelScroll() {
  if (wheelFrame !== undefined) {
    cancelAnimationFrame(wheelFrame);
  }
  wheelFrame = undefined;
  wheelTarget = undefined;
}

function animateWheelScroll() {
  wheelFrame = undefined;
  if (wheelTarget === undefined || dragging || !minimapEnabled() || minimapCollapsed()) {
    cancelWheelScroll();
    return;
  }
  const maximum = documentMetrics().scrollMaximum;
  wheelTarget = clamp(wheelTarget, 0, maximum);
  const remaining = wheelTarget - window.scrollY;
  if (Math.abs(remaining) <= MINIMAP_WHEEL_SNAP_THRESHOLD) {
    window.scrollTo({ top: wheelTarget, behavior: "instant" });
    wheelTarget = undefined;
    return;
  }
  window.scrollTo({ top: window.scrollY + remaining * MINIMAP_WHEEL_EASE, behavior: "instant" });
  wheelFrame = requestAnimationFrame(animateWheelScroll);
}

function scrollMinimapWheel(delta) {
  const { scrollMaximum } = documentMetrics();
  const viewportTravel = Math.max(mapHeight - viewportHeight, 0);
  if (!scrollMaximum || !viewportTravel) {
    return;
  }
  const target = wheelTarget ?? window.scrollY;
  wheelTarget = clamp(
    target + delta * MINIMAP_WHEEL_TRACK_SCALE / viewportTravel * scrollMaximum,
    0,
    scrollMaximum,
  );
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) {
    window.scrollTo({ top: wheelTarget, behavior: "instant" });
    cancelWheelScroll();
  } else if (wheelFrame === undefined) {
    wheelFrame = requestAnimationFrame(animateWheelScroll);
  }
}

function dragViewportTo(viewportTop) {
  const viewportTravel = Math.max(mapHeight - viewportHeight, 0);
  const clampedTop = clamp(viewportTop, 0, viewportTravel);
  minimapViewport.style.top = `${clampedTop - mapOffset}px`;
  scrollFromViewportTop(clampedTop);
  // Dragging suppresses scheduled syncs; update the local strip immediately
  // so its visible edge never becomes a false document boundary.
  if (minimapDisplayMode === "local") {
    syncMinimapPosition();
  }
}

function normalizedWheelDelta(event) {
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
    return event.deltaY * WHEEL_LINE_HEIGHT;
  }

  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
    return event.deltaY * minimap.clientHeight;
  }

  return event.deltaY;
}

function pointerPosition(event) {
  const rect = minimap.getBoundingClientRect();
  return clamp(event.clientY - rect.top, 0, rect.height);
}

function pointerMapPosition(event) {
  return pointerPosition(event) + mapOffset;
}

minimap.addEventListener("pointerdown", (event) => {
  if (dragging || event.button !== 0 || event.isPrimary === false) {
    return;
  }

  cancelWheelScroll();
  const y = pointerMapPosition(event);
  const currentTop = viewportTopFromScrollPosition();
  const currentBottom = currentTop + viewportHeight;

  dragging = true;
  dragPointerId = event.pointerId;
  dragOffset = y >= currentTop && y <= currentBottom ? y - currentTop : viewportHeight / 2;
  minimap.setPointerCapture(event.pointerId);
  dragViewportTo(y - dragOffset);
  event.preventDefault();
});

minimap.addEventListener("pointermove", (event) => {
  if (!dragging || event.pointerId !== dragPointerId) {
    return;
  }
  // Pointer capture can survive a missed release. A hover must never pan.
  if (event.buttons !== undefined && !(event.buttons & 1)) {
    endDrag(event);
    return;
  }

  const coalescedEvents = event.getCoalescedEvents?.();
  const pointerEvent = coalescedEvents?.length
    ? coalescedEvents[coalescedEvents.length - 1]
    : event;
  dragViewportTo(pointerMapPosition(pointerEvent) - dragOffset);
});

function endDrag(event) {
  if (!dragging || (event?.pointerId !== undefined && event.pointerId !== dragPointerId)) {
    return;
  }

  const pointerId = dragPointerId;
  dragging = false;
  dragPointerId = null;
  if (pointerId !== null && minimap.hasPointerCapture(pointerId)) {
    minimap.releasePointerCapture(pointerId);
  }
  scheduleSync();
}

minimap.addEventListener("pointerup", endDrag);
minimap.addEventListener("pointercancel", endDrag);
minimap.addEventListener("lostpointercapture", endDrag);
// Releases outside the track and focus loss must also stop tracking.
window.addEventListener("pointerup", endDrag);
window.addEventListener("pointercancel", endDrag);
window.addEventListener("blur", () => endDrag());

minimap.addEventListener(
  "wheel",
  (event) => {
    const delta = normalizedWheelDelta(event);
    if (!delta) {
      return;
    }

    scrollMinimapWheel(delta);
    event.preventDefault();
  },
  { passive: false },
);

minimap.addEventListener("keydown", (event) => {
  const pageStep = Math.max(window.innerHeight - 80, 120);
  let target;

  if (event.key === "ArrowUp") {
    target = window.scrollY - 60;
  } else if (event.key === "ArrowDown") {
    target = window.scrollY + 60;
  } else if (event.key === "PageUp") {
    target = window.scrollY - pageStep;
  } else if (event.key === "PageDown") {
    target = window.scrollY + pageStep;
  } else if (event.key === "Home") {
    target = 0;
  } else if (event.key === "End") {
    target = documentMetrics().scrollMaximum;
  } else {
    return;
  }

  cancelWheelScroll();
  window.scrollTo({ top: target, behavior: "auto" });
  event.preventDefault();
});

rotateLeftButton?.addEventListener("click", () => rerenderThumbnails(-90));
rotateRightButton?.addEventListener("click", () => rerenderThumbnails(90));
minimapModeButton?.addEventListener("click", () => {
  setMinimapMode(minimapMode() === "overview" ? "local" : "overview");
});
minimapSwapSideButton?.addEventListener("click", () => {
  setMinimapSide(document.documentElement.classList.contains("minimap-left") ? "right" : "left");
});
minimapCollapseButton?.addEventListener("click", () => {
  setMinimapCollapsed(!minimapCollapsed());
});
minimapPageTabsButton?.addEventListener("click", () => setPageTabsEnabled(!pageTabsEnabled()));
pageTabsOptIn?.addEventListener("change", () => setPageTabsOptIn(pageTabsOptIn.checked));
scrollbarFollowsMinimap?.addEventListener("change", () => {
  setScrollbarFollowsMinimap(scrollbarFollowsMinimap.checked);
});
const storedMinimapPreference = localStorage.getItem(MINIMAP_STORAGE_KEY);
const storedMinimapMode = localStorage.getItem(MINIMAP_MODE_STORAGE_KEY);
const storedMinimapSide = localStorage.getItem(MINIMAP_SIDE_STORAGE_KEY);
const storedMinimapCollapsed = localStorage.getItem(MINIMAP_COLLAPSED_STORAGE_KEY);
const storedPageTabs = localStorage.getItem(PAGE_TABS_STORAGE_KEY);
const storedPageTabsOptIn = localStorage.getItem(PAGE_TABS_OPT_IN_STORAGE_KEY);
// Existing users who explicitly selected page tabs retain that preference.
const pageTabsOptedIn = storedPageTabsOptIn === "true" ||
  (storedPageTabsOptIn === null && storedPageTabs === "true");
setMinimapMode(storedMinimapMode === "local" ? "local" : "overview", false);
setMinimapSide(storedMinimapSide === "left" ? "left" : "right", false);
// The previous menu checkbox could hide navigation completely. Translate
// that legacy choice to a collapsible sidebar that can always be reopened.
setMinimapCollapsed(storedMinimapCollapsed === "true" ||
  (storedMinimapCollapsed === null && storedMinimapPreference === "false"), false);
if (scrollbarFollowsMinimap) {
  setScrollbarFollowsMinimap(localStorage.getItem(SCROLLBAR_FOLLOWS_MINIMAP_STORAGE_KEY) === "true", false);
}
setMinimapEnabled(true);
setPageTabsOptIn(pageTabsOptedIn, false);
setPageTabsEnabled(pageTabsOptedIn && storedPageTabs === "true", false);

if (!minimapEnabled() || window.innerWidth <= 700) {
  finishMinimapPreparation();
}

const mutationObserver = new MutationObserver(scheduleSync);
mutationObserver.observe(viewer, { childList: true, subtree: true });

const resizeObserver = new ResizeObserver(scheduleSync);
resizeObserver.observe(viewer);

if (leftScrollbar) {
  const scrollbarResizeObserver = new ResizeObserver(syncLeftScrollbar);
  scrollbarResizeObserver.observe(viewer);
  scrollbarResizeObserver.observe(leftScrollbar);
  window.addEventListener("scroll", () => {
    if (window.scrollY !== syncedScrollbarTop) syncLeftScrollbar();
  }, { passive: true });
  leftScrollbar.addEventListener("scroll", () => {
    const top = leftScrollbar.scrollTop;
    if (leftScrollbar.offsetWidth && top !== syncedScrollbarTop) {
      syncedScrollbarTop = top;
      window.scrollTo({ top, behavior: "instant" });
    }
  }, { passive: true });
}

window.addEventListener("scroll", () => scheduleSync(false), { passive: true });
// A new gesture in the document takes precedence over an unfinished minimap glide.
window.addEventListener("wheel", (event) => {
  if (!minimap.contains(event.target)) {
    cancelWheelScroll();
  }
}, { passive: true });
window.addEventListener("pointerdown", (event) => {
  if (!minimap.contains(event.target)) {
    endDrag();
    cancelWheelScroll();
  }
}, { passive: true });
window.addEventListener("pdf-viewer-document-ready", scheduleThumbnailPreparation);
window.addEventListener("resize", () => {
  scheduleSync();
  scheduleThumbnailPreparation();
});
window.addEventListener("pagehide", () => {
  endDrag();
  cancelWheelScroll();
  cancelScheduledThumbnailPreparation();
  thumbnailLoadGeneration += 1;
  thumbnailGeneration += 1;
  thumbnailDocument = undefined;
  thumbnailFingerprint = undefined;
});

scheduleSync();
scheduleThumbnailPreparation();
