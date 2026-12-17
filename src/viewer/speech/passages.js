const MAX_PASSAGE = 150;
const sentenceSegmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });

export function pdfSpeechPassages(items) {
  const text = items.filter(item => typeof item.str === "string").map(item => item.str)
    .join(" ").replace(/\s+/gu, " ").trim();
  const passages = [];
  for (const { segment } of sentenceSegmenter.segment(text)) {
    let remaining = segment.trim();
    while (remaining.length > MAX_PASSAGE) {
      let split = remaining.lastIndexOf(" ", MAX_PASSAGE);
      if (split <= 0) split = MAX_PASSAGE;
      // A UTF-16 slice must not cut a surrogate pair.
      if (/[\uD800-\uDBFF]/u.test(remaining[split - 1])) split -= 1;
      passages.push(remaining.slice(0, split));
      remaining = remaining.slice(split).trimStart();
    }
    if (remaining) passages.push(remaining);
  }
  return passages;
}

export function restoredSpeechPosition(value, numPages) {
  if (!Number.isSafeInteger(value?.page) || value.page < 1 || value.page > numPages ||
      !Number.isSafeInteger(value.index) || value.index < 0 ||
      typeof value.second !== "number" || !Number.isFinite(value.second) || value.second < 0) {
    return null;
  }
  return { page: value.page, index: value.index, second: value.second };
}
