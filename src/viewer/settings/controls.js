import { referenceClicksEnabled } from "../navigation/clickable-reference-links.js";
const THEME_STORAGE_KEY = "pdf-viewer-theme";
const SEC_COMMENT_DARK_MODE_KEY = "pdf-viewer-sec-comment-dark-mode";
const CLICKABLE_REFERENCES_STORAGE_KEY = "pdf-viewer-clickable-references";
const PRINTED_PAGE_JUMP_STORAGE_KEY = "pdf-viewer-printed-page-jump";
const MARKDOWN_COPY_STORAGE_KEY = "pdf-viewer-copy-as-markdown";
const TAGGED_PARAGRAPH_COPY_STORAGE_KEY = "pdf-viewer-copy-tagged-paragraphs";
const TWO_PAGE_STORAGE_KEY = "pdf-viewer-two-page-view";
const OFFSET_COVER_STORAGE_KEY = "pdf-viewer-offset-cover";
const AUTO_COPY_SELECTION_STORAGE_KEY = "pdf-viewer-copy-on-select";
const STUDIO_GREEN = "#43af49";

const toolsMenu = document.querySelector("#tools-menu");

function currentTheme() {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function syncThemePreference() {
  void chrome.storage.local.set({ [THEME_STORAGE_KEY]: currentTheme() });
}

function styleSettingCheckbox(input) {
  input.style.position = "static";
  input.style.width = "16px";
  input.style.height = "16px";
  input.style.margin = "0";
  input.style.opacity = "1";
  input.style.pointerEvents = "auto";
  input.style.accentColor = STUDIO_GREEN;
  input.style.cursor = "pointer";

  const customSwitch = input.nextElementSibling;
  if (customSwitch?.classList.contains("toggle-switch")) {
    customSwitch.hidden = true;
  }

  input.closest(".tool-toggle")?.classList.add("tool-button");
}

async function addSecCommentSetting() {
  if (!toolsMenu) {
    return;
  }

  const stored = await chrome.storage.local.get(SEC_COMMENT_DARK_MODE_KEY);
  const preserveImageColorsToggle = toolsMenu.querySelector("#preserve-image-colors");
  let enabled = stored[SEC_COMMENT_DARK_MODE_KEY] !== false;

  if (preserveImageColorsToggle instanceof HTMLInputElement) {
    styleSettingCheckbox(preserveImageColorsToggle);
  }

  const label = document.createElement("label");
  label.className = "tool-button tool-toggle";
  label.title = "Darken basic plaintext-style HTML pages (including SEC comments) when the viewer uses dark mode";

  const text = document.createElement("span");
  text.textContent = "Darken basic HTML pages";

  const input = document.createElement("input");
  input.id = "sec-comment-dark-mode";
  input.className = "toggle-input";
  input.type = "checkbox";
  input.checked = enabled;
  input.setAttribute("aria-label", text.textContent);
  styleSettingCheckbox(input);

  input.addEventListener("change", async () => {
    enabled = input.checked;
    await chrome.storage.local.set({ [SEC_COMMENT_DARK_MODE_KEY]: enabled });
  });

  label.append(text, input);

  if (!preserveImageColorsToggle) {
    const separator = document.createElement("div");
    separator.className = "menu-separator";
    separator.setAttribute("role", "separator");
    toolsMenu.append(separator);
  }

  toolsMenu.append(label);
}

const themeObserver = new MutationObserver((mutations) => {
  if (mutations.some((mutation) => mutation.attributeName === "data-theme")) {
    syncThemePreference();
  }
});

themeObserver.observe(document.documentElement, {
  attributes: true,
  attributeFilter: ["data-theme"],
});

function installClickableReferencesSetting() {
  const input = document.querySelector("#clickable-references");
  if (!input) return;
  const apply = (enabled, persist = true) => {
    input.checked = enabled;
    document.documentElement.classList.toggle("clickable-references-disabled", !enabled);
    if (persist) localStorage.setItem(CLICKABLE_REFERENCES_STORAGE_KEY, String(enabled));
  };
  apply(referenceClicksEnabled(localStorage.getItem(CLICKABLE_REFERENCES_STORAGE_KEY)), false);
  input.addEventListener("change", () => apply(input.checked));
}

function installPrintedPageJumpSetting() {
  const toggle = document.querySelector("#printed-page-jump-opt-in");
  const form = document.querySelector("#printed-page-jump");
  if (!toggle || !form) return;

  const apply = (enabled, persist = true) => {
    toggle.checked = enabled;
    form.hidden = !enabled;
    form.inert = !enabled;
    if (persist) localStorage.setItem(PRINTED_PAGE_JUMP_STORAGE_KEY, String(enabled));
  };

  // The dedicated field is opt-in; the * shortcut in the ordinary page input
  // remains available even while this extra toolbar control is hidden.
  apply(localStorage.getItem(PRINTED_PAGE_JUMP_STORAGE_KEY) === "true", false);
  toggle.addEventListener("change", () => apply(toggle.checked));
}

function installMarkdownCopySetting() {
  const toggle = document.querySelector("#copy-as-markdown");
  if (!toggle) return;
  styleSettingCheckbox(toggle);
  toggle.checked = localStorage.getItem(MARKDOWN_COPY_STORAGE_KEY) === "true";
  toggle.addEventListener("change", () => {
    localStorage.setItem(MARKDOWN_COPY_STORAGE_KEY, String(toggle.checked));
  });
}

function installTaggedParagraphCopySetting() {
  const toggle = document.querySelector("#copy-tagged-paragraphs");
  if (!toggle) return;
  styleSettingCheckbox(toggle);
  toggle.checked = localStorage.getItem(TAGGED_PARAGRAPH_COPY_STORAGE_KEY) !== "false";
  toggle.addEventListener("change", () => {
    localStorage.setItem(TAGGED_PARAGRAPH_COPY_STORAGE_KEY, String(toggle.checked));
  });
}

function installAutoCopySelectionSetting() {
  const toggle = document.querySelector("#copy-on-select");
  if (!toggle) return;
  styleSettingCheckbox(toggle);
  toggle.checked = localStorage.getItem(AUTO_COPY_SELECTION_STORAGE_KEY) === "true";
  toggle.addEventListener("change", () => {
    localStorage.setItem(AUTO_COPY_SELECTION_STORAGE_KEY, String(toggle.checked));
  });
}

installClickableReferencesSetting();
installPrintedPageJumpSetting();
installMarkdownCopySetting();
installTaggedParagraphCopySetting();
installAutoCopySelectionSetting();
syncThemePreference();
void addSecCommentSetting();

const TOOLBAR_HEIGHT = 52;
const PAGE_HORIZONTAL_GUTTER = 32;
const DEFAULT_MAX_PAGE_WIDTH = 1100;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.1;

let zoomMode = "custom";
let zoomScale = 1;
let zoomRenderTimer;
let zoomResizeTimer;

function addZoomStyles() {
  const style = document.createElement("style");
  style.textContent = `
    .zoom-control {
      display: flex;
      flex: 0 0 auto;
      align-items: center;
      height: 34px;
      overflow: hidden;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--control-bg);
      color: var(--text);
    }

    .zoom-button,
    .zoom-level {
      height: 32px;
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--text);
      cursor: pointer;
    }

    .zoom-button {
      width: 34px;
      font-size: 18px;
      line-height: 1;
    }

    .zoom-level {
      width: 46px;
      color: var(--muted);
      font-size: 12px;
      font-variant-numeric: tabular-nums;
      cursor: default;
    }

    .fit-height-button,
    .fit-width-button {
      width: 36px;
    }

    .fit-height-button {
      border-right: 1px solid var(--border);
    }

    .fit-width-button {
      border-left: 1px solid var(--border);
    }

    .fit-icon {
      width: 19px;
      height: 19px;
      vertical-align: middle;
    }

    .zoom-button:hover:not(:disabled),
    .fit-height-button[aria-pressed="true"],
    .fit-width-button[aria-pressed="true"] {
      background: var(--control-hover);
      color: var(--text);
    }

    .zoom-button:disabled,
    .zoom-level:disabled {
      cursor: default;
      opacity: 0.45;
    }

    .zoom-button:focus-visible,
    .zoom-level:focus-visible {
      position: relative;
      z-index: 1;
      outline: 2px solid var(--search-focus-border);
      outline-offset: -2px;
    }

    .viewer {
      width: max-content;
      min-width: 100%;
      --zoom-page-width: min(1100px, calc(100vw - 32px));
    }

    .page {
      flex: 0 0 auto;
      width: var(--zoom-page-width);
      max-width: none;
    }

    .viewer[data-zoom-mode="fit-height"] .page {
      width: auto;
      height: var(--zoom-page-height);
    }

    .viewer:not([data-zoom-mode="fit-height"]) .page {
      height: auto;
    }

    @media (max-width: 720px) {
      .zoom-button {
        width: 30px;
      }

      .fit-height-button,
      .fit-width-button {
        width: 32px;
      }

      .zoom-level {
        width: 42px;
      }
    }

    @media print {
      .viewer {
        width: auto;
        min-width: 0;
      }

      .page {
        width: 100% !important;
        height: auto !important;
      }
    }
  `;
  document.head.append(style);
}

function fitHeightIcon() {
  return `
    <svg class="fit-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M7 3h10" />
      <path d="M7 21h10" />
      <path d="M12 6v12" />
      <path d="m9 9 3-3 3 3" />
      <path d="m9 15 3 3 3-3" />
    </svg>
  `;
}

function fitWidthIcon() {
  return `
    <svg class="fit-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M3 7v10" />
      <path d="M21 7v10" />
      <path d="M6 12h12" />
      <path d="m9 9-3 3 3 3" />
      <path d="m15 9 3 3-3 3" />
    </svg>
  `;
}

function createZoomControls() {
  const nextPageButton = document.querySelector("#next-page");
  if (!nextPageButton) {
    return null;
  }

  const control = document.createElement("div");
  control.className = "zoom-control";
  control.setAttribute("role", "group");
  control.setAttribute("aria-label", "Zoom controls");

  const fitHeightButton = document.createElement("button");
  fitHeightButton.id = "fit-height";
  fitHeightButton.className = "zoom-button fit-height-button";
  fitHeightButton.type = "button";
  fitHeightButton.innerHTML = fitHeightIcon();
  fitHeightButton.title = "Fit page height to viewport";
  fitHeightButton.setAttribute("aria-label", "Fit page height to viewport");
  fitHeightButton.setAttribute("aria-pressed", "false");

  const zoomOutButton = document.createElement("button");
  zoomOutButton.id = "zoom-out";
  zoomOutButton.className = "zoom-button";
  zoomOutButton.type = "button";
  zoomOutButton.textContent = "−";
  zoomOutButton.title = "Zoom out";
  zoomOutButton.setAttribute("aria-label", "Zoom out");

  const zoomLevel = document.createElement("span");
  zoomLevel.id = "zoom-level";
  zoomLevel.className = "zoom-level";
  zoomLevel.textContent = "100%";
  zoomLevel.setAttribute("aria-label", "Zoom 100%");

  const zoomInButton = document.createElement("button");
  zoomInButton.id = "zoom-in";
  zoomInButton.className = "zoom-button";
  zoomInButton.type = "button";
  zoomInButton.textContent = "+";
  zoomInButton.title = "Zoom in";
  zoomInButton.setAttribute("aria-label", "Zoom in");

  const fitWidthButton = document.createElement("button");
  fitWidthButton.id = "fit-width";
  fitWidthButton.className = "zoom-button fit-width-button";
  fitWidthButton.type = "button";
  fitWidthButton.innerHTML = fitWidthIcon();
  fitWidthButton.title = "Fit page width to viewport";
  fitWidthButton.setAttribute("aria-label", "Fit page width to viewport");
  fitWidthButton.setAttribute("aria-pressed", "false");

  control.append(
    fitHeightButton,
    zoomOutButton,
    zoomLevel,
    zoomInButton,
    fitWidthButton,
  );
  nextPageButton.insertAdjacentElement("afterend", control);

  return {
    control,
    fitHeightButton,
    zoomOutButton,
    zoomLevel,
    zoomInButton,
    fitWidthButton,
  };
}

function fitWidthBase() {
  if (document.querySelector("#viewer")?.dataset.pageLayout === "two-up") {
    return viewportPageWidth();
  }
  // Use the same available document width for custom zoom and fit-width.
  // Zooming above 100% can still overflow horizontally on purpose.
  return Math.min(DEFAULT_MAX_PAGE_WIDTH, viewportPageWidth());
}

function viewportPageWidth() {
  const root = document.documentElement;
  const minimapShell = document.querySelector("#minimap-shell");
  const minimapWidth =
    !root.classList.contains("minimap-disabled") &&
    !root.classList.contains("minimap-collapsed")
      ? minimapShell?.getBoundingClientRect().width || 0
      : 0;

  const horizontalGutter =
    window.innerWidth > 700 && !root.classList.contains("minimap-disabled")
      ? root.classList.contains("minimap-collapsed") ? 2 : PAGE_HORIZONTAL_GUTTER / 2 + 1
      : PAGE_HORIZONTAL_GUTTER;
  const leftScrollbarWidth = document.querySelector("#left-scrollbar")?.offsetWidth || 0;
  const availableWidth = (root.clientWidth || window.innerWidth) - leftScrollbarWidth;
  const usableWidth = availableWidth - minimapWidth - horizontalGutter;
  if (document.querySelector("#viewer")?.dataset.pageLayout === "two-up") {
    return Math.max(100, (usableWidth - 16) / 2);
  }
  return Math.max(160, usableWidth);
}

function viewportPageTop() {
  const viewer = document.querySelector("#viewer");
  return viewer ? Number.parseFloat(getComputedStyle(viewer).paddingTop) : TOOLBAR_HEIGHT + 1;
}

function viewportPageHeight() {
  const scrubber = document.querySelector("#document-scrubber");
  const viewportBottom = scrubber?.getBoundingClientRect().height
    ? scrubber.getBoundingClientRect().top
    : window.innerHeight;
  // Reserve only the page outline, not space for the following page.
  return Math.max(160, viewportBottom - viewportPageTop() - 1);
}

function applyZoomLayout() {
  const viewer = document.querySelector("#viewer");
  if (!viewer) {
    return;
  }

  viewer.dataset.zoomMode = zoomMode;

  if (zoomMode === "fit-height") {
    viewer.style.setProperty("--zoom-page-height", `${viewportPageHeight()}px`);
    const pageWidth = viewer.querySelector(".page")?.getBoundingClientRect().width;
    if (pageWidth) {
      viewer.style.setProperty("--zoom-page-width", `${pageWidth}px`);
    }
    return;
  }

  viewer.style.removeProperty("--zoom-page-height");
  const pageWidth = zoomMode === "custom"
    ? fitWidthBase() * zoomScale
    : viewportPageWidth();
  viewer.style.setProperty("--zoom-page-width", `${Math.max(viewer.dataset.pageLayout === "two-up" ? 100 : 160, pageWidth)}px`);
}

function captureZoomAnchor() {
  const viewportY = TOOLBAR_HEIGHT + Math.max(0, window.innerHeight - TOOLBAR_HEIGHT) / 2;
  const pageNumber = Number.parseInt(document.querySelector("#page-number")?.value, 10);
  const centeredPage = document.elementFromPoint(window.innerWidth / 2, viewportY)?.closest(".page");
  const page = centeredPage
    || (Number.isFinite(pageNumber) ? document.querySelector(`.page[data-page="${pageNumber}"]`) : null);

  if (!page) {
    return null;
  }

  const rect = page.getBoundingClientRect();
  if (!(rect.height > 0)) {
    return null;
  }

  return {
    page,
    ratio: (viewportY - rect.top) / rect.height,
    viewportY,
  };
}

function restoreZoomAnchor(anchor) {
  if (!anchor) {
    return;
  }

  const rect = anchor.page.getBoundingClientRect();
  if (!(rect.height > 0)) {
    return;
  }

  window.scrollTo({
    left: window.scrollX,
    top: Math.max(
      0,
      window.scrollY + rect.top + rect.height * anchor.ratio - anchor.viewportY,
    ),
    behavior: "instant",
  });
}

function applyZoomLayoutPreservingPosition() {
  const anchor = captureZoomAnchor();
  applyZoomLayout();
  restoreZoomAnchor(anchor);
}

function currentRelativeScale() {
  const currentPage = document.querySelector(".page[aria-label='Page " + document.querySelector("#page-number")?.value + "']")
    || document.querySelector(".page");

  if (!currentPage) {
    return zoomMode === "custom" ? zoomScale : 1;
  }

  return currentPage.getBoundingClientRect().width / fitWidthBase();
}

const zoomControls = createZoomControls();

function syncZoomControls() {
  if (!zoomControls) {
    return;
  }

  const scale = Math.max(0, currentRelativeScale());
  const percentage = Math.round(scale * 100);

  zoomControls.zoomLevel.textContent = `${percentage}%`;
  zoomControls.zoomLevel.setAttribute("aria-label", `Zoom ${percentage}%`);
  zoomControls.zoomOutButton.disabled = scale <= MIN_ZOOM + 0.001;
  zoomControls.zoomInButton.disabled = scale >= MAX_ZOOM - 0.001;
  zoomControls.fitHeightButton.setAttribute("aria-pressed", String(zoomMode === "fit-height"));
  zoomControls.fitWidthButton.setAttribute("aria-pressed", String(zoomMode === "fit-width"));
}

function forceViewerRerender() {
  window.dispatchEvent(new Event("pdf-viewer-rerender"));
}

function scheduleViewerRerender() {
  clearTimeout(zoomRenderTimer);
  zoomRenderTimer = setTimeout(() => {
    forceViewerRerender();
    requestAnimationFrame(syncZoomControls);
  }, 80);
}

function setCustomZoom(scale) {
  zoomMode = "custom";
  zoomScale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
  applyZoomLayoutPreservingPosition();
  syncZoomControls();
  scheduleViewerRerender();
}

function zoomBy(delta) {
  const currentScale = zoomMode === "custom" ? zoomScale : currentRelativeScale();
  const nextScale = Math.round((currentScale + delta) * 10) / 10;
  setCustomZoom(nextScale);
}

function fitWidth() {
  zoomMode = "fit-width";
  zoomScale = 1;
  applyZoomLayoutPreservingPosition();
  syncZoomControls();
  scheduleViewerRerender();
}

function fitHeight() {
  // Scroll-based page tracking runs on a frame; prefer the page actually in view
  // over a possibly stale page-number field when the button is clicked.
  const viewportTop = viewportPageTop();
  const viewportCenter = viewportTop + viewportPageHeight() / 2;
  const visiblePage = document.elementFromPoint(window.innerWidth / 2, viewportCenter)?.closest(".page");
  const pageNumber = Number.parseInt(document.querySelector("#page-number")?.value, 10);
  const page = visiblePage
    || document.querySelector(`.page[data-page="${pageNumber}"]`)
    || document.querySelector(".page");

  zoomMode = "fit-height";
  const fitAndAlign = () => {
    applyZoomLayout();
    if (page && page.isConnected !== false) {
      restoreZoomAnchor({ page, ratio: 0, viewportY: viewportPageTop() });
    }
  };
  fitAndAlign();
  syncZoomControls();
  scheduleViewerRerender();

  // Settle any fit-dependent layout on the very next frame, before it paints.
  // This should not require a second click or override a newer zoom choice.
  requestAnimationFrame(() => {
    if (zoomMode !== "fit-height") return;
    fitAndAlign();
    syncZoomControls();
  });
}

if (zoomControls) {
  addZoomStyles();
  zoomControls.fitHeightButton.addEventListener("click", fitHeight);
  zoomControls.zoomOutButton.addEventListener("click", () => zoomBy(-ZOOM_STEP));
  zoomControls.zoomInButton.addEventListener("click", () => zoomBy(ZOOM_STEP));
  zoomControls.fitWidthButton.addEventListener("click", fitWidth);

  document.addEventListener(
    "keydown",
    (event) => {
      if (!(event.metaKey || event.ctrlKey)) {
        return;
      }

      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        event.stopPropagation();
        zoomBy(ZOOM_STEP);
      } else if (event.key === "-") {
        event.preventDefault();
        event.stopPropagation();
        zoomBy(-ZOOM_STEP);
      } else if (event.key === "0") {
        event.preventDefault();
        event.stopPropagation();
        fitWidth();
      }
    },
    true,
  );

  const viewer = document.querySelector("#viewer");
  if (viewer) {
    const pageObserver = new MutationObserver((mutations) => {
      let addedPage = false;

      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node instanceof HTMLElement && node.matches(".page")) {
            addedPage = true;
          }
        }
      }

      if (addedPage) {
        requestAnimationFrame(syncZoomControls);
      }
    });

    pageObserver.observe(viewer, { childList: true });
  }

  window.addEventListener("resize", () => {
    clearTimeout(zoomResizeTimer);
    zoomResizeTimer = setTimeout(() => {
      applyZoomLayoutPreservingPosition();
      syncZoomControls();
      scheduleViewerRerender();
    }, 120);
  });

  window.addEventListener("pdf-viewer-minimap-layout-change", (event) => {
    applyZoomLayout();
    const anchor = event.detail;
    if (anchor) {
      const rect = anchor.page.getBoundingClientRect();
      window.scrollTo({
        left: window.scrollX,
        top: window.scrollY + rect.top + rect.height * anchor.ratio - anchor.viewportY,
        behavior: "instant",
      });
    }
    syncZoomControls();
    scheduleViewerRerender();
  });

  applyZoomLayout();
  syncZoomControls();
}
function installPageLayoutSettings() {
  const viewer = document.querySelector("#viewer");
  const twoPageToggle = document.querySelector("#two-page-view");
  const offsetCoverToggle = document.querySelector("#offset-cover");
  if (!viewer || !twoPageToggle || !offsetCoverToggle) return;

  styleSettingCheckbox(twoPageToggle);
  styleSettingCheckbox(offsetCoverToggle);
  twoPageToggle.checked = localStorage.getItem(TWO_PAGE_STORAGE_KEY) === "true";
  offsetCoverToggle.checked = localStorage.getItem(OFFSET_COVER_STORAGE_KEY) === "true";

  const apply = (persist = false) => {
    const anchor = persist ? captureZoomAnchor() : null;
    viewer.dataset.pageLayout = twoPageToggle.checked ? "two-up" : "single";
    viewer.dataset.offsetCover = String(offsetCoverToggle.checked);
    offsetCoverToggle.disabled = !twoPageToggle.checked;
    offsetCoverToggle.closest(".tool-toggle").style.opacity = twoPageToggle.checked ? "1" : "0.5";

    applyZoomLayout();
    restoreZoomAnchor(anchor);
    syncZoomControls();
    if (persist) {
      localStorage.setItem(TWO_PAGE_STORAGE_KEY, String(twoPageToggle.checked));
      localStorage.setItem(OFFSET_COVER_STORAGE_KEY, String(offsetCoverToggle.checked));
      scheduleViewerRerender();
    }
  };

  twoPageToggle.addEventListener("change", () => apply(true));
  offsetCoverToggle.addEventListener("change", () => apply(true));
  apply();
}

installPageLayoutSettings();
