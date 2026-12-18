import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../../../src/viewer/navigation/minimap/index.js', import.meta.url), 'utf8')
  .replace(/^import \{ pdfDocumentSessionReady \} from "\.\.\/\.\.\/document\/session\.js";\n/, '')
  .replace(/^import \{[\s\S]*?\} from "\.\/cache\.js";\n/, '');
const styles = readFileSync(new URL('../../../src/viewer/navigation/minimap/index.css', import.meta.url), 'utf8');
const viewerStyles = readFileSync(new URL('../../../src/viewer/viewer.css', import.meta.url), 'utf8');
const viewerSource = readFileSync(new URL('../../../src/viewer/viewer.js', import.meta.url), 'utf8');
const viewerMarkup = readFileSync(new URL('../../../src/viewer.html', import.meta.url), 'utf8');
function fixture(count, height = 900, initialPreferences = {}) {
  const windowEvents = [];
  const windowListeners = {};
  const window = { innerHeight: height, scrollY: 0, location: { pathname: '/src/viewer.html', search: '' },
    addEventListener(type, callback) { windowListeners[type] = callback; },
    dispatchEvent(event) { windowEvents.push(event.type); },
    scrollTo({ top, behavior }) { this.scrollY = top; this.lastScrollBehavior = behavior; } };
  const tiles = Array.from({ length: count }, () => ({ clientWidth: 80, style: {} }));
  const pages = tiles.map((_, index) => ({ querySelector() { return null; },
    getBoundingClientRect() { return { width: 1000, height: 1400, top: index * 1420 - window.scrollY }; } }));
  const listeners = {};
  const track = { clientHeight: height - 52,
    style: { setProperty(name, value) { this[name] = value; } },
    addEventListener(type, callback) { listeners[type] = callback; },
    contains(target) { return target === this; }, setAttribute() {},
    setPointerCapture(pointerId) { this.capturedPointer = pointerId; },
    hasPointerCapture(pointerId) { return this.capturedPointer === pointerId; },
    releasePointerCapture(pointerId) {
      if (this.capturedPointer === pointerId) this.capturedPointer = null;
    } };
  const viewport = { style: {} };
  const optIn = { checked: false, addEventListener(type, callback) { listeners[`opt-in-${type}`] = callback; } };
  const scrollbarPreference = {
    checked: false,
    addEventListener(type, callback) { listeners[`scrollbar-preference-${type}`] = callback; },
  };
  const pageTabsButton = {
    hidden: true,
    setAttribute() {},
    addEventListener(type, callback) { listeners[`page-tabs-${type}`] = callback; },
  };
  const minimapPageContainer = {
    children: tiles,
    style: {},
    querySelectorAll: selector => selector === '.minimap-page' ? tiles : [],
    querySelector: () => null,
    replaceChildren(...children) { this.children = children; },
  };
  const elements = { '#viewer': { querySelectorAll: () => pages }, '#minimap': track,
    '#minimap-pages': minimapPageContainer, '#minimap-viewport': viewport,
    '#page-tabs-opt-in': optIn, '#minimap-page-tabs-toggle': pageTabsButton,
    '#scrollbar-follows-minimap': scrollbarPreference };
  const classes = new Set();
  const document = { querySelector: selector => elements[selector],
    documentElement: { scrollHeight: count * 1420, classList: {
      contains: value => classes.has(value),
      add(value) { classes.add(value); },
      toggle(value, force) { force ? classes.add(value) : classes.delete(value); },
    } } };
  const storedValues = new Map(Object.entries(initialPreferences));
  const localStorage = {
    getItem: key => storedValues.get(key) ?? null,
    setItem: (key, value) => storedValues.set(key, value),
  };
  const observer = class { observe() {} };
  const chrome = { runtime: { getURL: value => value } };
  const context = vm.createContext({ document, window, localStorage, chrome,
    pdfDocumentSessionReady: new Promise(() => {}),
    GlobalWorkerOptions: {}, VerbosityLevel: { ERRORS: 0 }, URLSearchParams, Event, MutationObserver: observer,
    ResizeObserver: observer, CustomEvent: class extends Event {
      constructor(type, options) { super(type); this.detail = options.detail; }
    }, WheelEvent: { DOM_DELTA_LINE: 1, DOM_DELTA_PAGE: 2 }, requestAnimationFrame() { return 1; } });
  vm.runInContext(source, context);
  const sync = () => vm.runInContext('syncMinimap()', context);
  sync();
  return { window, windowEvents, windowListeners, pages, tiles, track, viewport, optIn, pageTabsButton, scrollbarPreference, classes, storedValues, context, sync, listeners, minimapPageContainer };
}

test('switching to local view keeps thumbnails unclipped at the middle and end', () => {
  const f = fixture(100);
  const maximum = 100 * 1420 - f.window.innerHeight;
  for (const scrollY of [maximum / 2, maximum]) {
    f.window.scrollY = scrollY;
    vm.runInContext('setMinimapMode("local")', f.context);
    f.sync();
    const height = parseFloat(f.minimapPageContainer.style.height);
    const offset = vm.runInContext('mapOffset', f.context);
    assert.equal(height, 100 * 112);
    assert.ok(offset > f.track.clientHeight);
    assert.ok(height - offset >= f.track.clientHeight);

    vm.runInContext('setMinimapMode("overview")', f.context);
    f.sync();
    assert.equal(parseFloat(f.minimapPageContainer.style.height), f.track.clientHeight);
    assert.equal(vm.runInContext('mapOffset', f.context), 0);
  }
});

test('short overview documents keep natural proportions and switch safely when the rail is resized', () => {
  for (const count of [1, 2, 5, 9]) {
    const f = fixture(count, 1900);
    for (const height of [1900, 200, 1600]) {
      f.window.innerHeight = height;
      f.track.clientHeight = height - 52;
      f.sync();
      const naturalHeight = count * 112;
      const expectedHeight = Math.min(naturalHeight, f.track.clientHeight);
      const last = f.tiles.at(-1);
      const lastBottom = parseFloat(last.style.top) + parseFloat(last.style.height);
      assert.ok(Math.abs(lastBottom - expectedHeight) < 0.00001, `page count ${count}, rail ${f.track.clientHeight}: ${lastBottom} != ${expectedHeight}`);
      assert.ok(Math.abs(parseFloat(f.tiles[0].style.height) - expectedHeight / count) < 0.00001);
      assert.ok(!f.classes.has('minimap-local'), 'the selected button mode remains Overview');
      assert.equal(f.classes.has('minimap-local-active'), naturalHeight <= f.track.clientHeight);
      assert.equal(f.storedValues.get('pdf-viewer-minimap-mode'), undefined);
      assert.equal(vm.runInContext('mapOffset', f.context), 0);
      vm.runInContext('scrollFromViewportTop(mapHeight - viewportHeight)', f.context);
      assert.equal(f.window.scrollY, Math.max(count * 1420 - height, 0));
      f.window.scrollY = 0;
    }
  }
});

test('short overview documents sharpen every visible thumbnail on Retina without changing preferences', async () => {
  for (const count of [1, 5]) {
    const f = fixture(count, 1900, { 'pdf-viewer-minimap-mode': 'overview' });
    const renders = [];
    const attached = [];
    f.context.yieldToBrowser = async () => {};
    f.context.renderThumbnail = async (pageNumber, generation, width) => {
      renders.push({ pageNumber, width });
      return { width, height: width * 1.4, remove() {} };
    };
    f.tiles.forEach(tile => { tile.append = canvas => attached.push(canvas); });
    f.window.devicePixelRatio = 2;
    vm.runInContext(`thumbnailDocument = { numPages: ${count} }`, f.context);
    f.sync();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(renders.map(render => render.pageNumber).sort((a, b) => a - b), Array.from({ length: count }, (_, index) => index + 1));
    assert.ok(renders.every(({ width }) => width === 160));
    assert.equal(attached.length, count);
    assert.ok(attached.every(canvas => canvas.className === 'minimap-local-thumbnail' && canvas.width === 160));
    assert.match(styles, /:is\(\.minimap-local, \.minimap-local-active\) \.minimap-local-thumbnail\s*\{[^}]*display:\s*block/);
    assert.equal(f.storedValues.get('pdf-viewer-minimap-mode'), 'overview');
  }
});

test('the minimap reaches the document bottom when a horizontal scrollbar takes up space', () => {
  const f = fixture(2);
  const root = f.context.document.documentElement;
  root.clientHeight = f.window.innerHeight - 10;
  f.sync();
  vm.runInContext('scrollFromViewportTop(mapHeight - viewportHeight)', f.context);
  assert.equal(f.window.scrollY, root.scrollHeight - root.clientHeight);
});

test('explicit local mode keeps natural thumbnail heights and fades the unused tail', () => {
  const f = fixture(2, 1900, { 'pdf-viewer-minimap-mode': 'local' });
  assert.ok(f.classes.has('minimap-local'));
  assert.equal(f.track.style['--minimap-content-height'], '224px');
  assert.equal(f.track.style['--minimap-tail-fade-height'], '112px');
  assert.match(styles, /\.minimap::after\s*\{[\s\S]*?top:\s*min\(var\(--minimap-content-height, 100%\), 100%\)/);
  assert.match(styles, /\.minimap-pages\s*\{[\s\S]*?z-index:\s*1/);

  f.window.innerHeight = 200;
  f.track.clientHeight = 148;
  f.sync();
  assert.equal(parseFloat(f.tiles[0].style.height), 112);
  assert.equal(f.track.style['--minimap-content-height'], '148px');
});

test('local minimap packs page thumbnails without viewer gaps', () => {
  const f = fixture(3, 900, { 'pdf-viewer-minimap-mode': 'local' });
  assert.equal(parseFloat(f.tiles[0].style.top), 0);
  assert.equal(parseFloat(f.tiles[1].style.top), 112);
  assert.equal(parseFloat(f.tiles[2].style.top), 224);
});

test('long documents compress every page into the visible minimap track', () => {
  const f = fixture(100);
  const first = f.tiles[0];
  const last = f.tiles.at(-1);
  const lastBottom = parseFloat(last.style.top) + parseFloat(last.style.height);
  assert.equal(parseFloat(first.style.top), 0);
  assert.ok(parseFloat(first.style.height) < 112);
  assert.ok(Math.abs(lastBottom - f.track.clientHeight) < 0.00001);

  f.window.scrollY = 142000 - f.window.innerHeight;
  f.sync();
  assert.equal(parseFloat(first.style.top), 0);
  assert.ok(Math.abs(parseFloat(last.style.top) + parseFloat(last.style.height) - f.track.clientHeight) < 0.00001);
});

test('very long documents allow subpixel page bands instead of overflowing the track', () => {
  const f = fixture(2000);
  const last = f.tiles.at(-1);
  assert.ok(parseFloat(f.tiles[0].style.height) < 1);
  assert.ok(parseFloat(last.style.top) + parseFloat(last.style.height) <= f.track.clientHeight + 0.00001);
  assert.match(styles, /\.minimap-page\s*\{[\s\S]*?min-height:\s*0;/);
});

test('dragging to the end reaches the document end for short and long maps', () => {
  for (const count of [2, 100]) {
    const f = fixture(count);
    vm.runInContext('scrollFromViewportTop(mapHeight - viewportHeight)', f.context);
    assert.equal(f.window.scrollY, count * 1420 - f.window.innerHeight);
    vm.runInContext('scrollFromViewportTop(0)', f.context);
    assert.equal(f.window.scrollY, 0);
  }
});


test('minimap navigation bypasses the viewer smooth-scroll CSS', () => {
  const f = fixture(100);
  vm.runInContext('scrollFromViewportTop((mapHeight - viewportHeight) / 2)', f.context);
  assert.equal(f.window.lastScrollBehavior, 'instant');
  assert.match(viewerStyles, /html\s*\{[\s\S]*?scroll-behavior:\s*smooth/);
});


test('dragging the viewport follows the latest pointer position immediately', () => {
  const f = fixture(100);
  f.track.getBoundingClientRect = () => ({ top: 0, height: f.track.clientHeight });
  f.track.setPointerCapture = () => {};

  let prevented = false;
  f.listeners.pointerdown({
    button: 0,
    clientY: 9,
    pointerId: 1,
    preventDefault() { prevented = true; },
  });
  f.listeners.pointermove({
    pointerId: 1, buttons: 1,
    clientY: 100,
    getCoalescedEvents() {
      return [{ clientY: 400 }];
    },
  });

  const viewportTop = 391;
  const viewportTravel = vm.runInContext('mapHeight - viewportHeight', f.context);
  const maximum = 100 * 1420 - f.window.innerHeight;
  assert.ok(prevented);
  assert.equal(parseFloat(f.viewport.style.top), viewportTop);
  assert.ok(Math.abs(f.window.scrollY - viewportTop / viewportTravel * maximum) < 0.00001);
  assert.match(source, /function scheduleSync\(layoutChanged = true\) \{[\s\S]*?syncFrame \|\| dragging/);
});


test('local minimap pans its thumbnail strip during dragging all the way to document bounds', () => {
  const f = fixture(100, 900, { 'pdf-viewer-minimap-mode': 'local' });
  const maximum = 100 * 1420 - f.window.innerHeight;
  f.track.getBoundingClientRect = () => ({ top: 0, height: f.track.clientHeight });
  f.track.setPointerCapture = () => {};
  f.track.hasPointerCapture = () => true;
  f.track.releasePointerCapture = () => {};
  const center = f.track.clientHeight / 2;

  f.window.scrollY = maximum / 2;
  f.sync();
  const initialOffset = vm.runInContext('mapOffset', f.context);
  f.listeners.pointerdown({ button: 0, clientY: center, pointerId: 1, preventDefault() {} });
  f.listeners.pointermove({ pointerId: 1, buttons: 1, clientY: 0 });
  const shiftedOffset = vm.runInContext('mapOffset', f.context);
  assert.ok(shiftedOffset < initialOffset, 'the local strip follows the drag upwards');
  assert.equal(f.minimapPageContainer.style.transform, `translateY(${-shiftedOffset}px)`);
  for (let move = 0; move < 50; move++) f.listeners.pointermove({ pointerId: 1, buttons: 1, clientY: 0 });
  assert.equal(f.window.scrollY, 0, 'the true start remains reachable beyond the initial local slice');
  assert.equal(vm.runInContext('mapOffset', f.context), 0);
  f.listeners.pointerup({ pointerId: 1 });

  f.window.scrollY = maximum / 2;
  f.sync();
  f.listeners.pointerdown({ button: 0, clientY: center, pointerId: 2, preventDefault() {} });
  f.listeners.pointermove({ pointerId: 2, buttons: 1, clientY: f.track.clientHeight });
  for (let move = 0; move < 50; move++) {
    f.listeners.pointermove({ pointerId: 2, buttons: 1, clientY: f.track.clientHeight });
  }
  assert.equal(f.window.scrollY, maximum, 'the true end remains reachable beyond the initial local slice');
  const lastOffset = vm.runInContext('mapOffset', f.context);
  const maximumOffset = vm.runInContext('mapHeight - minimapTrackHeight', f.context);
  assert.equal(lastOffset, maximumOffset);
  f.listeners.pointerup({ pointerId: 2 });
});


test('minimap drag stops when the primary button is no longer held', () => {
  for (const mode of ['overview', 'local']) {
    const f = fixture(100, 900, { 'pdf-viewer-minimap-mode': mode });
    f.track.getBoundingClientRect = () => ({ top: 0, height: f.track.clientHeight });
    f.listeners.pointerdown({ button: 0, buttons: 1, pointerId: 7, clientY: 200, preventDefault() {} });
    f.listeners.pointermove({ pointerId: 7, buttons: 1, clientY: 350 });
    const atRelease = f.window.scrollY;
    // Simulate missing pointerup: movement without a button must not navigate.
    f.listeners.pointermove({ pointerId: 7, buttons: 0, clientY: 700 });
    assert.equal(f.window.scrollY, atRelease);
    assert.equal(vm.runInContext('dragging', f.context), false);
    assert.equal(f.track.hasPointerCapture(7), false);
    f.listeners.pointermove({ pointerId: 7, buttons: 0, clientY: 20 });
    assert.equal(f.window.scrollY, atRelease);
  }
});

test('minimap drag ends when capture or window-level input is lost', () => {
  for (const ending of ['lostpointercapture', 'window-pointerup', 'window-pointercancel', 'blur', 'outside-pointerdown']) {
    const f = fixture(100);
    f.track.getBoundingClientRect = () => ({ top: 0, height: f.track.clientHeight });
    f.listeners.pointerdown({ button: 0, pointerId: 3, clientY: 200, preventDefault() {} });
    f.listeners.pointermove({ pointerId: 3, buttons: 1, clientY: 350 });
    const atRelease = f.window.scrollY;
    if (ending === 'lostpointercapture') f.listeners.lostpointercapture({ pointerId: 3 });
    else if (ending === 'window-pointerup') f.windowListeners.pointerup({ pointerId: 3 });
    else if (ending === 'window-pointercancel') f.windowListeners.pointercancel({ pointerId: 3 });
    else if (ending === 'blur') f.windowListeners.blur();
    else f.windowListeners.pointerdown({ target: {} });

    assert.equal(vm.runInContext('dragging', f.context), false, ending);
    assert.equal(f.track.hasPointerCapture(3), false, ending);
    f.listeners.pointermove({ pointerId: 3, buttons: 1, clientY: 700 });
    assert.equal(f.window.scrollY, atRelease, ending);
  }
});

test('unrelated pointers cannot move, steal, or end an active minimap drag', () => {
  const f = fixture(100);
  f.track.getBoundingClientRect = () => ({ top: 0, height: f.track.clientHeight });
  f.listeners.pointerdown({ button: 0, pointerId: 3, clientY: 200, preventDefault() {} });
  const startingScroll = f.window.scrollY;
  f.listeners.pointermove({ pointerId: 4, buttons: 1, clientY: 700 });
  f.listeners.pointerup({ pointerId: 4 });
  f.listeners.pointerdown({ button: 0, pointerId: 4, clientY: 700, preventDefault() {} });
  assert.equal(f.window.scrollY, startingScroll);
  assert.equal(vm.runInContext('dragging', f.context), true);
  f.listeners.pointermove({ pointerId: 3, buttons: 1, clientY: 350 });
  assert.notEqual(f.window.scrollY, startingScroll);
  f.listeners.pointerup({ pointerId: 3 });
  assert.equal(vm.runInContext('dragging', f.context), false);
});

function animationHarness(f) {
  // The fixture's initial requestAnimationFrame stub never executes its callback.
  vm.runInContext('syncFrame = undefined', f.context);
  let nextId = 0;
  const frames = new Map();
  f.context.requestAnimationFrame = callback => {
    const id = ++nextId;
    frames.set(id, callback);
    return id;
  };
  f.context.cancelAnimationFrame = id => frames.delete(id);
  return {
    step() {
      const callbacks = Array.from(frames.values());
      frames.clear();
      callbacks.forEach(callback => callback());
    },
    settle() {
      for (let step = 0; frames.size && step < 100; step++) this.step();
      assert.equal(frames.size, 0, 'wheel animation should settle');
    },
    get pending() { return frames.size; },
  };
}

test('wheel navigation eases full-document travel and accumulates rapid deltas', () => {
  for (const count of [2, 100]) {
    for (const deltaMode of [0, 1, 2]) {
      const f = fixture(count);
      const animation = animationHarness(f);
      const maximum = count * 1420 - f.window.innerHeight;
      f.window.scrollY = maximum / 2;
      f.sync();
      let prevented = false;
      const deltaY = 0.1;
      const normalized = deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? f.track.clientHeight : 1);
      const travel = vm.runInContext('mapHeight - viewportHeight', f.context);
      const perEventTravel = normalized * 0.55 / travel * maximum;
      // Rapid wheel events add to one pending target, capped at the document end.
      const expectedTarget = Math.min(maximum, maximum / 2 + perEventTravel * 2);
      f.listeners.wheel({ deltaY, deltaMode, preventDefault() { prevented = true; } });
      f.listeners.wheel({ deltaY, deltaMode, preventDefault() {} });
      assert.equal(f.window.scrollY, maximum / 2, 'wheel targets should be animated, not jump');
      assert.ok(prevented);
      assert.equal(animation.pending, 1, 'rapid inputs should share one animation');
      assert.ok(Math.abs(vm.runInContext('wheelTarget', f.context) - expectedTarget) < 0.00001);
      animation.step();
      assert.ok(f.window.scrollY > maximum / 2);
      assert.ok(f.window.scrollY < expectedTarget);
      animation.settle();
      assert.ok(Math.abs(f.window.scrollY - expectedTarget) < 0.00001);
      f.listeners.wheel({ deltaY: -1000000, deltaMode, preventDefault() {} });
      animation.settle();
      assert.equal(f.window.scrollY, 0);
    }
  }
});

test('dragging interrupts minimap wheel easing without delayed snapback', () => {
  const f = fixture(100);
  const animation = animationHarness(f);
  f.track.getBoundingClientRect = () => ({ top: 0, height: f.track.clientHeight });
  f.track.setPointerCapture = () => {};
  f.window.scrollY = 1000;
  f.listeners.wheel({ deltaY: 100, deltaMode: 0, preventDefault() {} });
  assert.equal(animation.pending, 1);
  f.listeners.pointerdown({ button: 0, clientY: 60, pointerId: 1, preventDefault() {} });
  assert.equal(animation.pending, 0);
  assert.equal(vm.runInContext('wheelTarget', f.context), undefined);
  animation.settle();
  assert.equal(f.window.lastScrollBehavior, 'instant');
});

test('regular document scrolling cancels an unfinished minimap glide', () => {
  const f = fixture(100);
  const animation = animationHarness(f);
  f.listeners.wheel({ deltaY: 100, deltaMode: 0, preventDefault() {} });
  assert.equal(animation.pending, 1);
  f.windowListeners.wheel({ target: {} });
  assert.equal(animation.pending, 0);
  assert.equal(vm.runInContext('wheelTarget', f.context), undefined);
});

test('reduced-motion preference keeps minimap wheel navigation immediate', () => {
  const f = fixture(100);
  const animation = animationHarness(f);
  f.window.matchMedia = () => ({ matches: true });
  f.listeners.wheel({ deltaY: 10, deltaMode: 0, preventDefault() {} });
  assert.ok(f.window.scrollY > 0);
  assert.equal(animation.pending, 0);
});

test('scroll-only minimap updates skip expensive per-page geometry reads', () => {
  const f = fixture(100);
  const animation = animationHarness(f);
  let geometryReads = 0;
  f.pages.forEach(page => {
    const original = page.getBoundingClientRect;
    page.getBoundingClientRect = () => { geometryReads++; return original(); };
  });
  f.window.scrollY = 50000;
  f.windowListeners.scroll();
  animation.step();
  assert.equal(geometryReads, 0);
  assert.ok(parseFloat(f.viewport.style.top) > 0);
  vm.runInContext('scheduleSync()', f.context);
  animation.step();
  assert.ok(geometryReads > 0);
});

test('disabled minimap scrollbar matches the viewer theme and respects toolbar offsets', () => {
  assert.match(styles, /html\.minimap-disabled\s*\{\s*scrollbar-color:\s*auto;/);
  assert.match(
    styles,
    /html\.minimap-disabled::-webkit-scrollbar,\s*html\.minimap-disabled body::-webkit-scrollbar\s*\{\s*background:\s*var\(--native-scrollbar-background\);/,
  );
  assert.match(
    styles,
    /html\.minimap-disabled::-webkit-scrollbar-track,[\s\S]*?background:\s*var\(--body-bg\);[\s\S]*?margin-top:\s*var\(--native-scrollbar-top\);[\s\S]*?margin-bottom:\s*var\(--native-scrollbar-bottom\);/,
  );
  assert.match(
    styles,
    /html\.minimap-disabled::-webkit-scrollbar-thumb,[\s\S]*?background:\s*var\(--muted\);/,
  );
  assert.match(viewerStyles, /:root\s*\{[\s\S]*?--body-bg:\s*#000000;/);
  assert.match(viewerStyles, /:root\[data-theme="light"\]\s*\{[\s\S]*?--body-bg:\s*#ececef;/);
});

test('collapsed minimap keeps its accent thumb while offsetting the native scrollbar', () => {
  assert.match(
    styles,
    /html\.minimap-collapsed:not\(\.minimap-disabled\)\s*\{[\s\S]*?scrollbar-color:\s*auto;[\s\S]*?scrollbar-width:\s*auto;/,
  );
  assert.match(
    styles,
    /html\.minimap-collapsed:not\(\.minimap-disabled\) body::-webkit-scrollbar\s*\{\s*width:\s*10px;[\s\S]*?::-webkit-scrollbar:vertical[\s\S]*?background:\s*var\(--native-scrollbar-background\);/,
  );
  assert.match(
    styles,
    /html\.minimap-collapsed:not\(\.minimap-disabled\)::-webkit-scrollbar-track:vertical,[\s\S]*?background:\s*var\(--body-bg\);[\s\S]*?margin-top:\s*var\(--native-scrollbar-top\);[\s\S]*?margin-bottom:\s*var\(--native-scrollbar-bottom\);/,
  );
  assert.match(
    styles,
    /html\.minimap-collapsed:not\(\.minimap-disabled\)::-webkit-scrollbar-thumb:vertical[\s\S]*?border-radius:\s*999px;[\s\S]*?background:\s*var\(--accent, #43af49\);[\s\S]*?background-clip:\s*content-box;/,
  );
});

test('expanded minimap keeps the native horizontal scrollbar available', () => {
  assert.match(
    styles,
    /html:not\(\.minimap-disabled\)::-webkit-scrollbar:horizontal,[\s\S]*?\{\s*height:\s*10px;/,
  );
  assert.match(
    styles,
    /html:not\(\.minimap-disabled\):not\(\.minimap-collapsed\)::-webkit-scrollbar,[\s\S]*?\{\s*width:\s*0;\s*\}/,
  );
  assert.doesNotMatch(styles, /scrollbar-width:\s*none/);
});

test('native scrollbar gutter respects toolbar rows, the scrubber, and split-view clearance', () => {
  assert.match(
    styles,
    /:root\s*\{\s*--native-scrollbar-top:\s*52px;\s*--split-view-bottom-clearance:\s*0px;\s*--native-scrollbar-bottom:\s*calc\(var\(--document-scrubber-height, 0px\) \+ var\(--split-view-bottom-clearance\)\);/,
  );
  assert.match(styles, /@media\s*\(max-width:\s*1200px\)\s*\{\s*:root:has\(#document-scrubber:not\(\[hidden\]\)\)\s*\{\s*--split-view-bottom-clearance:\s*48px;/);
  assert.match(styles, /:root\.toolbar-two-rows\s*\{\s*--native-scrollbar-top:\s*100px;/);
  assert.match(
    styles,
    /--native-scrollbar-background:\s*linear-gradient\([\s\S]*?var\(--toolbar-bg\)[\s\S]*?var\(--border\)[\s\S]*?var\(--body-bg\)/,
  );
  assert.match(
    styles,
    /html\.minimap-collapsed:not\(\.minimap-disabled\):is\(:not\(\.minimap-left\), \.scrollbar-follows-minimap\)\s*\{\s*--native-scrollbar-bottom:\s*calc\(var\(--document-scrubber-height, 0px\) \+ 36px \+ var\(--split-view-bottom-clearance\)\);/,
  );
  assert.match(viewerStyles, /\.document-scrubber\s*\{[\s\S]*?width:\s*100vw;/);
});


test('collapsed minimap toggle stays outside the native scrollbar and keeps its border', () => {
  assert.match(styles, /\.minimap-collapsed \.minimap-shell\s*\{[^}]*?right:\s*0;/);
  assert.doesNotMatch(styles, /right:\s*calc\(100% - 100vw\)/);
  assert.match(styles, /\.minimap-collapsed \.minimap-controls\s*\{[^}]*?border:\s*1px solid var\(--border\);/);
  assert.match(styles, /\.minimap-collapsed\.minimap-left \.minimap-shell\s*\{[^}]*?right:\s*auto;[^}]*?left:\s*0;/);
});

test('minimap has a dedicated collapse button without a duplicate settings toggle', () => {
  const f = fixture(3);
  assert.doesNotMatch(viewerMarkup, /id="show-minimap"/);
  assert.match(viewerMarkup, /id="minimap-collapse"/);
  assert.equal(f.classes.has('minimap-disabled'), false);
  assert.equal(f.track.tabIndex, 0);
  assert.equal(f.storedValues.get('pdf-viewer-show-minimap'), undefined);
});

test('legacy disabled minimap preference migrates to re-expandable collapse', () => {
  const f = fixture(5, 900, { 'pdf-viewer-show-minimap': 'false' });
  assert.equal(f.classes.has('minimap-disabled'), false);
  assert.equal(f.classes.has('minimap-collapsed'), true);
  assert.equal(f.track.tabIndex, -1);
  vm.runInContext('setMinimapCollapsed(false)', f.context);
  assert.equal(f.classes.has('minimap-collapsed'), false);
  assert.equal(f.track.tabIndex, 0);
  assert.equal(f.storedValues.get('pdf-viewer-minimap-collapsed'), 'false');
});

test('scrollbar follows the minimap only when its saved toggle is on', () => {
  const key = 'pdf-viewer-scrollbar-follows-minimap';
  const f = fixture(5, 900, { 'pdf-viewer-minimap-side': 'left' });
  assert.equal(f.scrollbarPreference.checked, false);
  assert.equal(f.classes.has('scrollbar-follows-minimap'), false);
  assert.equal(f.storedValues.has(key), false);

  f.scrollbarPreference.checked = true;
  f.listeners['scrollbar-preference-change']();
  assert.equal(f.classes.has('scrollbar-follows-minimap'), true);
  assert.equal(f.storedValues.get(key), 'true');

  const restored = fixture(5, 900, Object.fromEntries(f.storedValues));
  assert.equal(restored.scrollbarPreference.checked, true);
  restored.scrollbarPreference.checked = false;
  restored.listeners['scrollbar-preference-change']();
  assert.equal(restored.classes.has('scrollbar-follows-minimap'), false);
  assert.equal(restored.storedValues.get(key), 'false');
});

test('the document becomes ready before the minimap finishes in the background', () => {
  assert.match(source, /MINIMAP_RENDER_CONCURRENCY\s*=\s*4/);
  assert.match(source, /await Promise\.allSettled\(/);
  assert.match(source, /requestIdleCallback\(start, \{ timeout: 1200 \}\)/);
  assert.match(source, /window\.addEventListener\("pdf-viewer-document-ready", scheduleThumbnailPreparation\)/);
  assert.match(source, /void loadThumbnailDocument\(loadGeneration\)[\s\S]*?\.finally\(finishMinimapPreparation\)/);
  assert.match(source, /classList\.add\("minimap-ready"\)/);
  assert.match(source, /classList\.toggle\("minimap-preparing", false\)/);
  assert.match(viewerSource, /requiredPageCount\s*=\s*Math\.min\(2, pdfDocument\.numPages\)/);
  assert.match(viewerSource, /classList\.add\("document-ready"\)/);
  assert.match(viewerSource, /dispatchEvent\(new Event\("pdf-viewer-document-ready"\)\)/);
  assert.doesNotMatch(viewerSource, /minimap-ready/);
  assert.match(viewerSource, /goToPage\(currentPage, "auto"\);\s*keepRenderWindow\(currentPage\);/);
  assert.doesNotMatch(viewerSource, /status\.remove\(\)/);
  assert.match(viewerStyles, /html:not\(\.document-ready\) \.page\s*\{[\s\S]*?visibility:\s*hidden/);
  assert.match(viewerStyles, /\.document-ready \.status:not\(\.error\)\s*\{[\s\S]*?display:\s*none/);
  assert.doesNotMatch(viewerStyles, /\.minimap-preparing \.page/);
  assert.match(styles, /\.minimap-preparing \.minimap-shell\s*\{[\s\S]*?translateX\(110%\)/);
  assert.match(styles, /transform 1100ms cubic-bezier/);
});

test('thumbnail edges fade softly into the minimap background', () => {
  assert.doesNotMatch(styles, /\.minimap\s*\{[\s\S]*?border-left:/);
  assert.match(styles, /\.minimap-strip\s*\{[\s\S]*?-webkit-mask-image:\s*linear-gradient\(/);
  assert.match(styles, /\.minimap-strip\s*\{[\s\S]*?mask-image:\s*linear-gradient\(/);
  assert.match(styles, /transparent[\s\S]*?#000 6%[\s\S]*?#000 94%[\s\S]*?transparent/);
});

test('overview thumbnails retain their compact default resolution', () => {
  assert.match(source, /MINIMAP_THUMBNAIL_WIDTH\s*=\s*80/);
  assert.match(source, /MINIMAP_THUMBNAIL_RENDER_WIDTH\s*=\s*50/);
  assert.match(source, /renderWidth = MINIMAP_THUMBNAIL_RENDER_WIDTH/);
  assert.match(source, /scale:\s*renderWidth\s*\/\s*Math\.max\(baseViewport\.width, 1\)/);
});

test('local thumbnails render at display density and keep a bounded cache while navigating', async () => {
  const f = fixture(1000);
  const renders = [];
  f.context.yieldToBrowser = async () => {};
  f.context.renderThumbnail = async (pageNumber, generation, width) => {
    renders.push({ pageNumber, width });
    return { width, height: width * 1.4, remove() {} };
  };
  f.tiles.forEach(tile => { tile.append = () => {}; });
  f.window.devicePixelRatio = 2;
  vm.runInContext('thumbnailDocument = { numPages: 1000 }; setMinimapMode("local")', f.context);
  for (const ratio of [0, 0.25, 0.5, 0.75, 1]) {
    f.window.scrollY = ratio * (1000 * 1420 - f.window.innerHeight);
    f.sync();
    await vm.runInContext('renderLocalThumbnails()', f.context);
    // A sync starts the worker; let its pending render/yield microtasks finish.
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(vm.runInContext('localThumbnails.size <= 32', f.context));
    assert.ok(vm.runInContext('localThumbnailTargets.every(({ pageNumber }) => localThumbnails.has(pageNumber))', f.context));
  }
  assert.ok(renders.length > 32);
  assert.ok(renders.every(({ width }) => width === 160));
  const count = renders.length;
  vm.runInContext('setMinimapMode("overview")', f.context);
  f.sync();
  await vm.runInContext('renderLocalThumbnails()', f.context);
  assert.equal(renders.length, count);
  vm.runInContext('clearLocalThumbnails()', f.context);
  assert.equal(vm.runInContext('localThumbnails.size', f.context), 0);
});

test('local thumbnails discard pending renders after navigation or rotation', async () => {
  const f = fixture(1000);
  let completeRender;
  const attached = [];
  f.tiles.forEach((tile, index) => { tile.append = () => attached.push(index + 1); });
  f.context.renderThumbnail = () => new Promise(resolve => { completeRender = resolve; });
  f.context.yieldToBrowser = async () => {};
  vm.runInContext('thumbnailDocument = { numPages: 1000 }; setMinimapMode("local")', f.context);
  f.sync();
  const canvas = { width: 80, height: 112 };
  vm.runInContext('thumbnailGeneration += 1; clearLocalThumbnails()', f.context);
  completeRender(canvas);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.deepEqual(attached, []);
  assert.equal(canvas.width, 0);
  assert.equal(vm.runInContext('localThumbnails.size', f.context), 0);
});

test('persistent thumbnail caching still respects navigation visibility and page tabs', () => {
  assert.match(source, /restoreCachedThumbnailStrip\(generation\)/);
  assert.match(source, /void cacheThumbnailStrip\(strip\)/);
  assert.match(source, /composeThumbnailStrip\(thumbnails\)/);
  assert.match(source, /minimapPages\.append\(strip\)/);
  assert.match(source, /"image\/png"/);
  assert.match(source, /if \(thumbnailPreparationStarted \|\| !minimapEnabled\(\) \|\| pageTabsEnabled\(\) \|\| window\.innerWidth <= 700\)/);
  assert.doesNotMatch(source, /minimapToggle\.addEventListener/);
  assert.match(source, /thumbnailLoadGeneration \+= 1;[\s\S]*?thumbnailDocument = undefined/);
  assert.match(source, /scheduleThumbnailPreparation\(\);\s*$/);
  assert.doesNotMatch(source, /void loadThumbnailDocument\(\)\.catch/);
});

test('thumbnail teardown tolerates documents without a destroy method', () => {
  fixture(1);
  assert.doesNotMatch(source, /thumbnailDocument\?\.destroy\(\)/);
  assert.doesNotMatch(source, /documentToDestroy\.destroy\(\)/);
});

test('minimap shares the viewer document and its cached fingerprint', () => {
  assert.match(source, /const session = await pdfDocumentSessionReady/);
  assert.match(source, /thumbnailDocument = session\.document/);
  assert.match(source, /thumbnailFingerprint = session\.fingerprint/);
  assert.match(source, /cachedStripPromise = restoreCachedThumbnailStrip\(generation\);[\s\S]*?await waitForPageElements/);
  assert.doesNotMatch(source, /getDocument\(/);
  assert.doesNotMatch(source, /resolvePdfSource\(/);
  assert.match(viewerSource, /publishPdfDocument\(pdfDocument, OPS\)/);
});


test('minimap exposes persistent local, side-swap, and collapse controls', () => {
  assert.match(viewerMarkup, /id="minimap-swap-side"[\s\S]*id="minimap-mode"[\s\S]*id="minimap-collapse"/);
  assert.match(source, /MINIMAP_MODE_STORAGE_KEY = "pdf-viewer-minimap-mode"/);
  assert.match(source, /MINIMAP_SIDE_STORAGE_KEY = "pdf-viewer-minimap-side"/);
  assert.match(source, /MINIMAP_COLLAPSED_STORAGE_KEY = "pdf-viewer-minimap-collapsed"/);
  assert.match(source, /setMinimapMode\(minimapMode\(\) === "overview" \? "local" : "overview"\)/);
  assert.match(source, /setMinimapCollapsed\(!minimapCollapsed\(\)\)/);
  assert.match(styles, /\.minimap-left \.minimap-controls\s*\{[\s\S]*?flex-direction:\s*row-reverse/);
  assert.match(styles, /\.minimap-collapsed \.minimap-collapse\s*\{[\s\S]*?display:\s*grid/);
});

test('local minimap keeps natural thumbnail scale and moves the page background', () => {
  assert.match(source, /displayMode === "overview"[\s\S]*?trackHeight \/ widthScaledHeight[\s\S]*?: 1/);
  assert.match(source, /mapOffset =[\s\S]*?minimapDisplayMode === "local"[\s\S]*?viewportTop \+ viewportHeight \/ 2 - minimapTrackHeight \/ 2/);
  assert.match(source, /minimapPages\.style\.transform = `translateY\(\$\{\-mapOffset\}px\)`/);
  assert.match(source, /function pointerMapPosition\(event\)[\s\S]*?\+ mapOffset/);
});

test('numbered page tabs require opt-in and remain dismissible without losing the option', () => {
  const f = fixture(5);
  assert.equal(f.optIn.checked, false, 'default setting is off');
  assert.equal(f.pageTabsButton.hidden, true, 'the № control is hidden until opted in');
  assert.equal(f.classes.has('minimap-page-tabs'), false);
  assert.equal(f.storedValues.has('pdf-viewer-page-tabs-opt-in'), false, 'load does not implicitly opt in');

  f.optIn.checked = true;
  f.listeners['opt-in-change']();
  assert.equal(f.pageTabsButton.hidden, false);
  assert.equal(f.classes.has('minimap-page-tabs'), true);
  assert.equal(f.storedValues.get('pdf-viewer-page-tabs-opt-in'), 'true');
  assert.equal(f.storedValues.get('pdf-viewer-page-tabs'), 'true');

  f.listeners['page-tabs-click']();
  assert.equal(f.classes.has('minimap-page-tabs'), false, '№ switches back to the minimap');
  assert.equal(f.optIn.checked, true, 'the feature stays available when viewing thumbnails');
  f.listeners['page-tabs-click']();
  assert.equal(f.classes.has('minimap-page-tabs'), true);

  f.optIn.checked = false;
  f.listeners['opt-in-change']();
  assert.equal(f.pageTabsButton.hidden, true);
  assert.equal(f.classes.has('minimap-page-tabs'), false);
  assert.equal(f.storedValues.get('pdf-viewer-page-tabs-opt-in'), 'false');
  assert.equal(f.storedValues.get('pdf-viewer-page-tabs'), 'false');
});

test('numbered page tab availability and mode restore independently', () => {
  const enabled = fixture(5, 900, {
    'pdf-viewer-page-tabs-opt-in': 'true',
    'pdf-viewer-page-tabs': 'true',
  });
  assert.equal(enabled.optIn.checked, true);
  assert.equal(enabled.pageTabsButton.hidden, false);
  assert.equal(enabled.classes.has('minimap-page-tabs'), true);

  const thumbnails = fixture(5, 900, {
    'pdf-viewer-page-tabs-opt-in': 'true',
    'pdf-viewer-page-tabs': 'false',
  });
  assert.equal(thumbnails.optIn.checked, true);
  assert.equal(thumbnails.pageTabsButton.hidden, false);
  assert.equal(thumbnails.classes.has('minimap-page-tabs'), false);

  const disabled = fixture(5, 900, {
    'pdf-viewer-page-tabs-opt-in': 'false',
    'pdf-viewer-page-tabs': 'true',
  });
  assert.equal(disabled.optIn.checked, false);
  assert.equal(disabled.pageTabsButton.hidden, true);
  assert.equal(disabled.classes.has('minimap-page-tabs'), false);

  const legacy = fixture(5, 900, { 'pdf-viewer-page-tabs': 'true' });
  assert.equal(legacy.optIn.checked, true, 'respect existing explicit use of the tab mode');
  assert.equal(legacy.classes.has('minimap-page-tabs'), true);
});

test('numbered page-tab opt-in expands a previously hidden legacy minimap', () => {
  const f = fixture(5, 900, { 'pdf-viewer-show-minimap': 'false' });
  assert.equal(f.classes.has('minimap-collapsed'), true);
  f.optIn.checked = true;
  f.listeners['opt-in-change']();
  assert.equal(f.classes.has('minimap-collapsed'), false);
  assert.equal(f.classes.has('minimap-page-tabs'), true);
});
