// PDF.js imageCoordinates contain normalized top-left, bottom-left, and top-right
// coordinates for each embedded image. Scanned pages may be built from tiles.
function imageAreaFraction(imageCoordinates, offset) {
  const topLeftX = imageCoordinates[offset];
  const topLeftY = imageCoordinates[offset + 1];
  const bottomLeftX = imageCoordinates[offset + 2];
  const bottomLeftY = imageCoordinates[offset + 3];
  const topRightX = imageCoordinates[offset + 4];
  const topRightY = imageCoordinates[offset + 5];
  const leftX = bottomLeftX - topLeftX;
  const leftY = bottomLeftY - topLeftY;
  const topX = topRightX - topLeftX;
  const topY = topRightY - topLeftY;

  return Math.abs(leftX * topY - leftY * topX);
}

export function hasPageSizedImage(imageCoordinates) {
  const SCANNED_PAGE_IMAGE_AREA_THRESHOLD = 0.8;
  const PAGE_COVERAGE_SAMPLE_GRID = 20;
  const cells = new Uint8Array(PAGE_COVERAGE_SAMPLE_GRID ** 2);
  let coveredCount = 0;

  for (let offset = 0; offset + 5 < (imageCoordinates?.length || 0); offset += 6) {
    const area = imageAreaFraction(imageCoordinates, offset);
    if (area >= SCANNED_PAGE_IMAGE_AREA_THRESHOLD) return true;
    if (area <= 0) continue;

    const x = imageCoordinates[offset];
    const y = imageCoordinates[offset + 1];
    const vx = imageCoordinates[offset + 2] - x;
    const vy = imageCoordinates[offset + 3] - y;
    const ux = imageCoordinates[offset + 4] - x;
    const uy = imageCoordinates[offset + 5] - y;
    const determinant = ux * vy - uy * vx;
    if (Math.abs(determinant) < Number.EPSILON) continue;

    const minX = Math.max(0, Math.floor(Math.min(x, x + ux, x + vx, x + ux + vx) * PAGE_COVERAGE_SAMPLE_GRID));
    const maxX = Math.min(PAGE_COVERAGE_SAMPLE_GRID, Math.ceil(Math.max(x, x + ux, x + vx, x + ux + vx) * PAGE_COVERAGE_SAMPLE_GRID));
    const minY = Math.max(0, Math.floor(Math.min(y, y + uy, y + vy, y + uy + vy) * PAGE_COVERAGE_SAMPLE_GRID));
    const maxY = Math.min(PAGE_COVERAGE_SAMPLE_GRID, Math.ceil(Math.max(y, y + uy, y + vy, y + uy + vy) * PAGE_COVERAGE_SAMPLE_GRID));

    for (let row = minY; row < maxY; row += 1) {
      for (let col = minX; col < maxX; col += 1) {
        const index = row * PAGE_COVERAGE_SAMPLE_GRID + col;
        if (cells[index]) continue;
        const dx = (col + 0.5) / PAGE_COVERAGE_SAMPLE_GRID - x;
        const dy = (row + 0.5) / PAGE_COVERAGE_SAMPLE_GRID - y;
        const u = (dx * vy - dy * vx) / determinant;
        const v = (ux * dy - uy * dx) / determinant;
        if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
          cells[index] = 1;
          coveredCount += 1;
          if (coveredCount / cells.length >= SCANNED_PAGE_IMAGE_AREA_THRESHOLD) return true;
        }
      }
    }
  }

  return false;
}

function rectForImage(coordinates, i) {
  const [x, y, bx, by, tx, ty] = coordinates.slice(i, i + 6);
  if (![x, y, bx, by, tx, ty].every(Number.isFinite)) return null;
  // Only apply text-row detection to near-axis-aligned images; it is not
  // designed to distinguish slanted or rotated illustrations from text.
  if (Math.abs(bx - x) > 0.04 || Math.abs(ty - y) > 0.04) return null;
  const clamp = (value) => Math.max(0, Math.min(1, value));
  return { x0: clamp(Math.min(x, tx)), y0: clamp(Math.min(y, by)),
    x1: clamp(Math.max(x, tx)), y1: clamp(Math.max(y, by)) };
}

export function hasScanTextTexture(pixels, width, height) {
  const total = width * height;
  if (width < 64 || height < 64 || pixels.length < total * 4) return false;
  let nonGray = 0;
  let light = 0;
  let dark = 0;
  let textBands = 0;
  let openBand = false;
  let quietRows = 0;
  for (let y = 0; y < height; y += 1) {
    let switches = 0;
    let ink = 0;
    let previous = false;
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      const r = pixels[at], g = pixels[at + 1], b = pixels[at + 2];
      const luma = (r * 2 + g * 5 + b) / 8;
      if (Math.max(r, g, b) - Math.min(r, g, b) > 30) nonGray += 1;
      if (luma >= 205) light += 1;
      const printed = luma < 150;
      if (printed) { ink += 1; dark += 1; }
      if (x && printed !== previous) switches += 1;
      previous = printed;
    }
    // Horizontal rows need both white margin and many short glyph-like
    // transitions. A continuous edge in a photograph is not a text band.
    const textRow = ink >= width * 0.045 && ink <= width * 0.58 &&
      switches >= Math.max(9, width * 0.085);
    if (textRow) {
      if (!openBand) textBands += 1;
      openBand = true;
    } else {
      if (ink < width * 0.025) quietRows += 1;
      openBand = false;
    }
  }
  return nonGray / total <= 0.07 && light / total >= 0.55 &&
    dark / total >= 0.018 && dark / total <= 0.26 &&
    quietRows / height >= 0.13 && textBands >= 8;
}

export function isScannedTextPage(imageCoordinates, canvas) {
  if (hasPageSizedImage(imageCoordinates)) return true;
  if (!canvas?.width || !canvas?.height || !imageCoordinates?.length) return false;
  const rects = [];
  for (let i = 0; i + 5 < imageCoordinates.length; i += 6) {
    const rect = rectForImage(imageCoordinates, i);
    if (rect) rects.push(rect);
  }
  if (!rects.length) return false;
  const size = ({ x0, y0, x1, y1 }) => (x1 - x0) * (y1 - y0);
  const bounds = rects.reduce((box, rect) => ({
    x0: Math.min(box.x0, rect.x0), y0: Math.min(box.y0, rect.y0),
    x1: Math.max(box.x1, rect.x1), y1: Math.max(box.y1, rect.y1),
  }));
  // Do not invert separate figures merely because native PDF text in the gap
  // makes the full canvas look text-like. A near-complete rectangular union
  // is required for the fallback when the scan is stored in multiple tiles.
  const biggest = [...rects].sort((a, b) => size(b) - size(a))[0];
  const nominated = [biggest];
  if (rects.length > 1) {
    const w = bounds.x1 - bounds.x0, h = bounds.y1 - bounds.y0;
    if (w > 0 && h > 0) {
      const normalized = rects.flatMap(({ x0, y0, x1, y1 }) => [
        (x0 - bounds.x0) / w, (y0 - bounds.y0) / h,
        (x0 - bounds.x0) / w, (y1 - bounds.y0) / h,
        (x1 - bounds.x0) / w, (y0 - bounds.y0) / h,
      ]);
      if (hasPageSizedImage(normalized)) nominated.push(bounds);
    }
  }
  for (const rect of nominated) {
    const w = rect.x1 - rect.x0, h = rect.y1 - rect.y0;
    if (w < 0.57 || h < 0.59 || size(rect) < 0.39) continue;
    const sourceWidth = canvas.width * w, sourceHeight = canvas.height * h;
    if (sourceWidth < 64 || sourceHeight < 64) continue;
    // Only read back a bounded sample, not the full high-DPI PDF canvas.
    const width = Math.min(192, Math.floor(sourceWidth));
    const height = Math.min(224, Math.floor(sourceHeight));
    try {
      const scratch = new OffscreenCanvas(width, height);
      const ctx = scratch.getContext("2d", { willReadFrequently: true });
      if (!ctx) continue;
      ctx.drawImage(canvas, canvas.width * rect.x0, canvas.height * rect.y0,
        sourceWidth, sourceHeight, 0, 0, width, height);
      if (hasScanTextTexture(ctx.getImageData(0, 0, width, height).data, width, height)) return true;
    } catch {
      // Keep original image preservation if pixel sampling is unavailable.
    }
  }
  return false;
}
