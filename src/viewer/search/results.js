export const normalizePastedSearch = text => text.replace(/[\r\n\u2028\u2029]+/gu, " ");

export function searchResultExcerpt(items, ranges, limit = 180) {
  let excerpt = "";
  let previous;
  for (const range of ranges) {
    const item = items[range.itemIndex];
    if (!item) continue;
    if (previous?.itemIndex !== range.itemIndex && excerpt) excerpt += " ";
    excerpt += item.str.slice(range.start, range.end).trim();
    if (excerpt.length > limit) return excerpt.slice(0, limit).trimEnd() + "…";
    previous = range;
  }
  return excerpt;
}

export function visibleSearchResults(matches, activeIndex, limit = 9) {
  if (!matches.length || activeIndex < 0) return [];
  const start = Math.max(0, Math.min(activeIndex - Math.floor(limit / 2), matches.length - limit));
  return matches.slice(start, start + limit).map((match, offset) => ({
    ...match, index: start + offset, active: start + offset === activeIndex,
  }));
}
