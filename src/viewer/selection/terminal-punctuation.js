// Snap only terminal punctuation (plus any closing quotes or brackets), not
// ordinary sentence punctuation followed by more text in the same span.
const ENDING_PUNCTUATION = /([.!?…。！？]+["'”’»\)\]\}]*)\s*$/u;

export function trailingPunctuationOffsets(text) {
  const match = ENDING_PUNCTUATION.exec(text);
  if (!match) return null;
  const start = text.length - match[0].length;
  return { start, end: start + match[1].length };
}

// A narrow left-side tolerance makes the final glyph easy to capture; moving
// directly before it keeps the punctuation out of the native selection.
export function shouldIncludeTrailingPunctuation({ x, y, rect, focusOffset, offsets, forward }) {
  if (!forward || !offsets || !rect || rect.width <= 0 || rect.height <= 0 ||
      focusOffset < offsets.start || focusOffset >= offsets.end) return false;
  const lead = Math.min(2, rect.width * 0.2);
  const vertical = Math.min(3, rect.height * 0.15);
  return x >= rect.left - lead && x <= rect.right + 2 &&
    y >= rect.top - vertical && y <= rect.bottom + vertical;
}


// Selection offsets are DOM UTF-16 offsets. Keep marks and contractions
// with the word, and carry attached punctuation at its trailing edge.
const WORD = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:['’\-‐‑][\p{L}\p{N}][\p{L}\p{N}\p{M}]*)*/gu;
const FOLLOWING_PUNCTUATION = /^[.!?,;:…。！？、，；：]*["'”’»\)\]\}]*/u;

export function snapWordOffset(text, offset, start) {
  for (const word of text.matchAll(WORD)) {
    const end = word.index + word[0].length;
    const punctuationEnd = end + FOLLOWING_PUNCTUATION.exec(text.slice(end))[0].length;
    if (word.index >= offset) break;
    // An exact stop at the start of punctuation is not a partial word.
    if (offset === end || offset >= punctuationEnd) continue;
    return start ? word.index : punctuationEnd;
  }
  return offset;
}

function attachAdjacentPunctuation(node, offset) {
  if (offset !== node.length || !node.length) return [node, offset];
  const layer = node.parentElement.closest(".text-layer");
  const span = node.parentElement.closest("span");
  if (!layer || span?.dataset.markdownEol === "true") return [node, offset];
  const doc = node.ownerDocument;
  const walker = doc.createTreeWalker(layer, 4); // NodeFilter.SHOW_TEXT
  walker.currentNode = node;
  const next = walker.nextNode();
  const nextSpan = next?.parentElement?.closest("span:not([role='img'])");
  if (!nextSpan || nextSpan.dataset.markdownSpaceBefore === "true") return [node, offset];
  const end = FOLLOWING_PUNCTUATION.exec(next.textContent)[0].length;
  if (!end) return [node, offset];

  // A separate PDF font run can carry the closing punctuation. Require it
  // to be beside the word on the same line, not in another column or row.
  const range = doc.createRange();
  function box(textNode, start, finish) {
    range.setStart(textNode, start);
    range.setEnd(textNode, finish);
    return range.getBoundingClientRect();
  }
  const last = box(node, offset - 1, offset);
  const punctuation = box(next, 0, end);
  const overlap = Math.min(last.bottom, punctuation.bottom) - Math.max(last.top, punctuation.top);
  const gap = Math.max(last.left - punctuation.right, punctuation.left - last.right, 0);
  if (last.width > 0 && punctuation.width > 0 && overlap > 0 &&
      gap <= Math.max(2, Math.min(last.height, punctuation.height) * 0.15)) {
    return [next, end];
  }
  return [node, offset];
}

export function snapDraggedWords(selection) {
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const {anchorNode, anchorOffset, focusNode, focusOffset} = selection;
  const isPdfText = node => node?.nodeType === 3 &&
    node.parentElement?.closest(".text-layer span:not([role='img'])");
  if (!isPdfText(anchorNode) || !isPdfText(focusNode)) return;

  const range = selection.getRangeAt(0);
  const forward = range.startContainer === anchorNode && range.startOffset === anchorOffset;
  const anchor = snapWordOffset(anchorNode.textContent, anchorOffset, forward);
  const focus = snapWordOffset(focusNode.textContent, focusOffset, !forward);
  if (anchor !== anchorOffset || focus !== focusOffset) {
    const anchorEdge = !forward && anchor !== anchorOffset
      ? attachAdjacentPunctuation(anchorNode, anchor) : [anchorNode, anchor];
    const focusEdge = forward && focus !== focusOffset
      ? attachAdjacentPunctuation(focusNode, focus) : [focusNode, focus];
    // Anchor and focus, rather than the normalized Range endpoints, preserve
    // backward dragging for any subsequent keyboard selection adjustment.
    selection.setBaseAndExtent(...anchorEdge, ...focusEdge);
  }
}
