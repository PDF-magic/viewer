import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../../src/viewer/viewer.js", import.meta.url), "utf8");
function loadFunction(name, context) {
  const definition = source.match(new RegExp(`(?:async )?function ${name}\\([^]*?\\n\\}`))?.[0];
  assert.ok(definition);
  vm.runInContext(definition, context);
}

test("sharp rendering prioritizes the nearest queued page after a distant jump", () => {
  const context = vm.createContext({
    currentPage: 1800,
    priorityRenderQueue: new Set([1, 1798, 1800, 1802]),
    backgroundRenderQueue: new Set([1799]),
  });
  loadFunction("takeNextQueuedPage", context);
  assert.equal(context.takeNextQueuedPage(), 1800);
});

test("sharp rendering uses fractional CSS widths and oversamples without fixed display dimensions", async () => {
  let children;
  let renderedViewport;
  let renderedTransform;
  const textContent = { items: [] };
  const structureCalls = [];
  const container = {
    clientWidth: 160,
    getBoundingClientRect: () => ({ width: 160.5 }),
    style: { setProperty() {} },
    classList: { add() {} }, contains() { return false; }, replaceChildren(...nodes) { children = nodes; },
  };
  const context = vm.createContext({
    renderedPages: new Set(), staleRenderedPages: new Set([1]),
    renderGeneration: 0, renderingAllPages: false, rotation: 0,
    pageElements: [container], completedSearchQuery: "",
    window: { devicePixelRatio: 2 },
    document: { createElement: () => ({ style: {}, getContext: () => ({}) }) },
    TextLayer: class { textDivs = []; async render() {} },
    pageIsInRenderWindow: () => true,
    findPrintedContentsEntries: () => [],
    markPdfTextStyles() {},
    markPdfTextStructure: (...args) => structureCalls.push(args),
    clickableSectionTargets: async () => new Map(),
    registerSearchText() {}, highlightTextLayer() {}, renderFootnoteHighlight() {}, markDocumentReady() {},
    pagePreviews: { hide() {} },
    pdfDocument: { async getPage() { return {
      getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale, scale, clone() { return this; } }),
      async getTextContent() { return textContent; },
      async getStructTree() { return null; },
      async getAnnotations() { return []; },
      render({ viewport, transform }) {
        renderedViewport = viewport;
        renderedTransform = transform;
        return { promise: Promise.resolve() };
      },
      cleanup() {},
    }; } },
  });
  loadFunction("pageCanvasOutputScale", context);
  loadFunction("renderPageNow", context);
  await context.renderPageNow(1);
  assert.equal(structureCalls.length, 1);
  assert.equal(structureCalls[0][0], children[1]);
  assert.equal(structureCalls[0][1], null);
  assert.equal(structureCalls[0][2], textContent);
  assert.equal(renderedViewport.width, 160.5);
  assert.equal(children[0].width, 401, "Oversample the precise displayed width at device pixel ratio 2");
  assert.equal(children[0].height, 535);
  assert.deepEqual([...renderedTransform], [2.5, 0, 0, 2.5, 0, 0]);
  assert.equal(children[0].style.width, undefined, "CSS must keep the full bitmap fitted during later resizes");
  assert.equal(children[0].style.height, undefined);
  assert.equal(context.staleRenderedPages.size, 0);
});

test("page canvas output scale respects device pixel ratio and large-page memory limits", () => {
  const context = vm.createContext({});
  loadFunction("pageCanvasOutputScale", context);
  const viewport = { width: 640, height: 900 };
  assert.equal(context.pageCanvasOutputScale(viewport, 1), 2);
  assert.equal(context.pageCanvasOutputScale(viewport, 2), 2.5);
  assert.equal(context.pageCanvasOutputScale(viewport, 3), 3);
  assert.equal(context.pageCanvasOutputScale(viewport, 0), 2);

  const largeViewport = { width: 5000, height: 6000 };
  const limitedScale = context.pageCanvasOutputScale(largeViewport, 3);
  assert.ok(largeViewport.width * largeViewport.height * limitedScale ** 2 <= 16_777_216 + 1);
  assert.ok(largeViewport.height * limitedScale <= 16_384);
});

test("changing render windows releases distant canvases and removes stale priority requests", () => {
  const released = [];
  const queued = [];
  const previews = [];
  const context = vm.createContext({
    pdfDocument: { numPages: 40 }, currentPage: 15, RENDER_WINDOW_RADIUS: 3,
    renderingAllPages: false, renderedPages: new Set([1, 14, 15, 16, 35]),
    staleRenderedPages: new Set([2, 13]),
    priorityRenderQueue: new Set([1, 15, 35]), backgroundRenderQueue: new Set([1, 14, 35]),
    pagePreviews: { update: (number) => previews.push(number) },
    releaseRenderedPage: (number) => released.push(number),
    queuePageRender: (number) => queued.push(number),
  });
  loadFunction("keepRenderWindow", context);
  context.keepRenderWindow();
  assert.deepEqual(released, [1, 35, 2]);
  assert.deepEqual([...context.priorityRenderQueue], [15]);
  assert.deepEqual([...context.backgroundRenderQueue], [14]);
  assert.deepEqual(previews, [15]);
  assert.deepEqual(queued, [12, 13, 14, 15, 16, 17, 18]);
  queued.length = 0;
  context.keepRenderWindow(15, false);
  assert.deepEqual(queued, [], "scrolling may update the window without queuing sharp work");
});

test("printing retains all sharp pages even if the render window changes", () => {
  const context = vm.createContext({
    pdfDocument: { numPages: 40 }, renderingAllPages: true, currentPage: 15,
    pagePreviews: { update() { assert.fail("Printing should not move the preview window"); } },
  });
  loadFunction("keepRenderWindow", context);
  context.keepRenderWindow();
});

test("overlapping resize refreshes retain bitmaps and queue the final viewport before rendering finishes", async () => {
  let finishRender;
  const rendering = new Promise(resolve => { finishRender = resolve; });
  const events = [];
  const context = vm.createContext({
    pdfDocument: { numPages: 40 }, currentPage: 15, RENDER_WINDOW_RADIUS: 3,
    renderGeneration: 0, renderingAllPages: false, sharpRenderTimer: 1,
    renderedPages: new Set([14, 15, 16]), staleRenderedPages: new Set(),
    priorityRenderQueue: new Set(), backgroundRenderQueue: new Set(),
    clearTimeout() {},
    pageAtViewportCenter() { context.currentPage = 16; },
    pagePreviews: { update: number => events.push(["preview", number]) },
    releaseRenderedPage() { assert.fail("A resize must retain the old bitmap until its replacement is ready"); },
    queuePageRender(number, priority) { events.push(["queue", number, priority]); return rendering; },
  });
  loadFunction("keepRenderWindow", context);
  loadFunction("refreshPageRendering", context);
  const first = context.refreshPageRendering();
  const second = context.refreshPageRendering();
  assert.equal(context.renderGeneration, 2);
  assert.equal(context.renderedPages.size, 0);
  assert.deepEqual([...context.staleRenderedPages], [14, 15, 16]);
  assert.equal(events.filter(event => event[0] === "queue" && event[1] === 16 && event[2]).length, 4);
  assert.ok(events.some(event => event[0] === "queue" && event[1] === 19), "Nearby work is queued without waiting for the old render");
  finishRender();
  await Promise.all([first, second]);
});

test("scrolling shows cached previews immediately and defers sharp rendering until it settles", () => {
  const events = [];
  const timers = [];
  const context = vm.createContext({
    pdfDocument: { numPages: 40 }, currentPage: 1, pageNumberInput: { value: "1" },
    previousButton: {}, nextButton: {}, sectionPopover: { hidden: true }, mimeHandlerActive: true,
    renderingAllPages: false,
    priorityRenderQueue: new Set([1]), backgroundRenderQueue: new Set([2]),
    sharpRenderTimer: undefined,
    recordCurrentPage() {},
    window: { dispatchEvent() {} }, CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options?.detail; } },
    clearTimeout() {}, setTimeout(callback, delay) { timers.push({ callback, delay }); return timers.length; },
    pagePreviews: { update: (number) => events.push(["preview", number]) },
    queuePageRender: (number) => events.push(["sharp", number]),
    keepRenderWindow: (number, queueNearby = true) => events.push(["window", number, queueNearby]),
  });
  loadFunction("setCurrentPage", context);
  context.setCurrentPage(30, true);
  assert.deepEqual(events, [["preview", 30], ["window", 30, false]]);
  assert.equal(context.priorityRenderQueue.size, 0);
  assert.equal(context.backgroundRenderQueue.size, 0);
  assert.equal(timers[0].delay, 120);
  timers[0].callback();
  assert.deepEqual(events.slice(2), [["sharp", 30], ["window", 30, true]]);
  context.renderingAllPages = true;
  context.priorityRenderQueue.add(1);
  context.backgroundRenderQueue.add(2);
  context.setCurrentPage(31, true);
  assert.equal(context.priorityRenderQueue.has(1), true, "scroll tracking must retain the print queue");
  assert.equal(context.backgroundRenderQueue.has(2), true);
});
