import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const minimap = readFileSync(new URL('../../../src/viewer/navigation/minimap/index.js', import.meta.url), 'utf8');
const settings = readFileSync(new URL('../../../src/viewer/settings/controls.js', import.meta.url), 'utf8');
const minimapStyles = readFileSync(new URL('../../../src/viewer/navigation/minimap/index.css', import.meta.url), 'utf8');
const viewer = readFileSync(new URL('../../../src/viewer/viewer.js', import.meta.url), 'utf8');
const capture = minimap.match(/function updateMinimapLayout\(update\) \{[\s\S]*?\n\}/)[0];
const listener = settings.match(/window.addEventListener\("pdf-viewer-minimap-layout-change", \(event\) => \{[\s\S]*?\n  \}\);/)[0];

test('minimap layout preserves the reading point synchronously through repeated size changes', () => {
  for (const ratio of [0.1, 0.5, 0.9]) {
    let height = 1400;
    const window = {
      innerHeight: 900, scrollY: 76 + 40 * height + ratio * height - 450, scrollX: 0,
      addEventListener(type, callback) { this.callback = callback; },
      dispatchEvent(event) { this.callback(event); },
      scrollTo({ top, behavior }) { assert.equal(behavior, 'instant'); this.scrollY = top; },
    };
    const pages = Array.from({ length: 100 }, (_, index) => ({
      getBoundingClientRect: () => ({ top: 76 + index * height - window.scrollY, height }),
    }));
    let renders = 0;
    const context = vm.createContext({
      window, viewer: { querySelectorAll: () => pages },
      CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
      applyZoomLayout() {}, syncZoomControls() {}, scheduleViewerRerender() { renders++; },
    });
    vm.runInContext(`${capture}\n${listener}`, context);
    for (const nextHeight of [1260, 1400, 1260, 1400]) {
      context.update = () => { height = nextHeight; };
      vm.runInContext('updateMinimapLayout(update)', context);
      const rect = pages[40].getBoundingClientRect();
      assert.ok(Math.abs(rect.top + rect.height * ratio - 450) < 0.00001);
    }
    assert.equal(renders, 4);
  }
});

test('collapsed minimap fit-width accounts for the browser scrollbar and outline gutters', () => {
  const viewportWidth = settings.match(/function viewportPageWidth\(\) \{[\s\S]*?\n\}/)[0];
  const classes = new Set(['minimap-collapsed']);
  const pageViewer = { dataset: { pageLayout: 'single' } };
  const leftScrollbar = { offsetWidth: 0 };
  const context = vm.createContext({
    PAGE_HORIZONTAL_GUTTER: 32,
    window: { innerWidth: 1200 },
    document: {
      documentElement: {
        clientWidth: 1185,
        classList: {
          contains(value) { return classes.has(value); },
        },
      },
      querySelector(selector) {
        if (selector === '#left-scrollbar') return leftScrollbar;
        return selector === '#viewer'
          ? pageViewer
          : { getBoundingClientRect: () => ({ width: 96 }) };
      },
    },
  });

  vm.runInContext(viewportWidth, context);
  assert.equal(vm.runInContext('viewportPageWidth()', context), 1183);
  assert.equal(vm.runInContext('viewportPageWidth()', context) + 2, context.document.documentElement.clientWidth);

  classes.add('minimap-left');
  assert.equal(vm.runInContext('viewportPageWidth()', context), 1183);
  context.document.documentElement.clientWidth = 1200;
  assert.equal(vm.runInContext('viewportPageWidth()', context), 1198);
  leftScrollbar.offsetWidth = 10;
  assert.equal(vm.runInContext('viewportPageWidth()', context), 1188);
  leftScrollbar.offsetWidth = 0;

  classes.add('minimap-disabled');
  assert.equal(vm.runInContext('viewportPageWidth()', context), 1168);
  classes.delete('minimap-disabled');
  pageViewer.dataset.pageLayout = 'two-up';
  assert.equal(vm.runInContext('viewportPageWidth()', context), 591);
  assert.match(
    minimapStyles,
    /html\.minimap-collapsed:not\(\.minimap-disabled\) \.viewer\[data-zoom-mode\]\s*\{[\s\S]*?padding-right:\s*1px;[\s\S]*?padding-left:\s*1px;/,
  );
});

test('100% custom zoom reserves the visible minimap width across split-view breakpoints', () => {
  const viewportWidth = settings.match(/function viewportPageWidth\(\) \{[\s\S]*?\n\}/)[0];
  const fitWidthBase = settings.match(/function fitWidthBase\(\) \{[\s\S]*?\n\}/)[0];
  const classes = new Set();
  const pageViewer = { dataset: { pageLayout: 'single' } };
  const context = vm.createContext({
    PAGE_HORIZONTAL_GUTTER: 32,
    DEFAULT_MAX_PAGE_WIDTH: 1100,
    window: { innerWidth: 901 },
    document: {
      documentElement: {
        get clientWidth() { return context.window.innerWidth; },
        classList: { contains: value => classes.has(value) },
      },
      querySelector(selector) {
        if (selector === '#viewer') return pageViewer;
        if (selector === '#minimap-shell') {
          return { getBoundingClientRect: () => ({ width: context.window.innerWidth > 700 ? 96 : 0 }) };
        }
        return null;
      },
    },
  });
  vm.runInContext(`${viewportWidth}\n${fitWidthBase}`, context);
  for (const width of [1201, 1200, 901, 900, 721, 720, 701, 700, 699]) {
    context.window.innerWidth = width;
    const expected = Math.min(1100, width - (width > 700 ? 113 : 32));
    assert.equal(context.fitWidthBase(), expected, `viewport width ${width}`);
    assert.equal(context.fitWidthBase(), Math.min(1100, context.viewportPageWidth()));
  }
  context.window.innerWidth = 900;
  classes.add('minimap-collapsed');
  assert.equal(context.fitWidthBase(), 898);
  classes.delete('minimap-collapsed');
  classes.add('minimap-disabled');
  assert.equal(context.fitWidthBase(), 868);
});

test('zoom refresh renders without rotation or page recentering', () => {
  const refresh = viewer.match(/async function refreshPageRendering\(\) \{[\s\S]*?\n\}/)[0];
  const force = settings.match(/function forceViewerRerender\(\) \{[\s\S]*?\n\}/)[0];
  assert.doesNotMatch(refresh, /scrollIntoView|scrollTo|rotation =/);
  assert.match(refresh, /queuePageRender\(currentPage, true\)/);
  assert.match(force, /pdf-viewer-rerender/);
  assert.doesNotMatch(force, /\.click\(/);
  assert.doesNotMatch(minimap, /new Event\("resize"\)/);
});
