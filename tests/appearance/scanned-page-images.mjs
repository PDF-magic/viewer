import assert from "node:assert/strict";
import test from "node:test";
import { hasPageSizedImage, hasScanTextTexture, isScannedTextPage } from "../../src/viewer/theme/scanned-page-images.js";

function image(x, y, width, height) {
  return [x, y, x, y + height, x + width, y];
}

test("dark mode recognizes a scanned page rendered as one large image", () => {
  assert.equal(hasPageSizedImage(image(0, 0, 0.8, 1)), true);
});

test("dark mode recognizes scanned pages split into rectangular image tiles", () => {
  // GAO report GGD-92-109 reproducer: white scan tiles must not be restored over inversion.
  const tiles = [
    ...image(0, 0, 0.5, 0.5),
    ...image(0.5, 0, 0.5, 0.5),
    ...image(0, 0.5, 0.5, 0.5),
    ...image(0.5, 0.5, 0.5, 0.5),
  ];
  assert.equal(hasPageSizedImage(tiles), true);
  assert.equal(hasPageSizedImage([
    ...image(0, 0, 0.9, 0.5),
    ...image(0, 0.5, 0.9, 0.5),
  ]), true);
});

test("overlapping images do not artificially count as a whole-page scan", () => {
  const repeated = Array.from({ length: 4 }, () => image(0, 0, 0.5, 0.5)).flat();
  assert.equal(hasPageSizedImage(repeated), false);
});

test("separate illustrations still preserve their original colors", () => {
  assert.equal(hasPageSizedImage([
    ...image(0.05, 0.05, 0.45, 0.5),
    ...image(0.55, 0.05, 0.4, 0.5),
  ]), false);
  assert.equal(hasPageSizedImage([]), false);
});

function fixtureImage(width, height, kind) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const glyph = x > 12 && x < width - 10 && y > 9 && y < height - 9 &&
        y % 13 < 5 && x % 7 < 3;
      if (glyph && kind === "text") data.fill(25, i, i + 3);
      if (kind === "figure" && x > 20 && x < width - 20 && y > 15 && y < height - 15) {
        data.fill(60, i, i + 3);
      }
      if (kind === "color") { data[i] = 220; data[i + 1] = 95; }
    }
  }
  return data;
}

test("inset text has scan-like bands unlike ordinary monochrome or color figures", () => {
  assert.equal(hasScanTextTexture(fixtureImage(160, 192, "text"), 160, 192), true);
  assert.equal(hasScanTextTexture(fixtureImage(160, 192, "figure"), 160, 192), false);
  assert.equal(hasScanTextTexture(fixtureImage(160, 192, "color"), 160, 192), false);
});

test("inset single and tiled scans use the same bounded sampling path", t => {
  const saved = globalThis.OffscreenCanvas;
  const sampled = [];
  globalThis.OffscreenCanvas = class {
    constructor(width, height) { this.width = width; this.height = height; }
    getContext() {
      return { drawImage: (...args) => sampled.push(args), getImageData: () => ({
        data: fixtureImage(this.width, this.height, "text"),
      }) };
    }
  };
  t.after(() => { globalThis.OffscreenCanvas = saved; });
  const canvas = { width: 3200, height: 4600 };
  assert.equal(isScannedTextPage(image(0.15, 0.08, 0.7, 0.82), canvas), true);
  assert.equal(isScannedTextPage([
    ...image(0.15, 0.08, 0.7, 0.41),
    ...image(0.15, 0.49, 0.7, 0.41),
  ], canvas), true);
  assert.equal(isScannedTextPage(image(0.2, 0.1, 0.3, 0.5), canvas), false);
  assert.equal(sampled.length, 2);
  assert.ok(sampled.every(args => args.at(-2) <= 192 && args.at(-1) <= 224));
});
