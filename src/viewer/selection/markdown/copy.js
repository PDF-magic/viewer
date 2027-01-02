import { repairCopiedRuns } from "./dehyphenate.js";
import { markdownTableFromRuns } from './table.js';

// PDF.js intentionally uses different fonts for selectable text and canvas
// rendering. Read the original font metadata, not text-layer computed styles.
export function fontTraits(font, textStyle = {}) {
  const name = [font?.name, font?.fontFamily, textStyle.fontFamily]
    .filter(value => typeof value === 'string').join(' ');
  return {
    bold: font?.bold === true || /(?:bold|black|heavy|semibold|demibold|extrabold|ultrabold)/i.test(name),
    italic: font?.italic === true || /(?:italic|oblique)/i.test(name),
  };
}

// PDF.js separates font/style runs into positioned text spans. An actual word
// space can therefore be visible on the page without existing in either span.
// Infer it only from a clear inline gap on the same baseline, not merely from
// a change in italic or bold styling (which can occur inside words).
export function hasPdfWordGap(previous, current) {
  if (!previous || previous.hasEOL || !previous.str || !current.str ||
      /\s$/u.test(previous.str) || /^\s/u.test(current.str) ||
      previous.dir === 'rtl' || current.dir === 'rtl') return false;
  const from = previous.transform;
  const to = current.transform;
  if (!Array.isArray(from) || from.length < 6 ||
      !Array.isArray(to) || to.length < 6 ||
      !(previous.width > 0) || !(current.width > 0)) return false;
  const fromLength = Math.hypot(from[0], from[1]);
  const toLength = Math.hypot(to[0], to[1]);
  if (!(fromLength > 0 && toLength > 0)) return false;
  const ux = from[0] / fromLength;
  const uy = from[1] / fromLength;
  if ((from[0] * to[0] + from[1] * to[1]) / (fromLength * toLength) < 0.98) return false;
  const dx = to[4] - from[4];
  const dy = to[5] - from[5];
  const fontHeight = Math.min(previous.height || fromLength, current.height || toLength);
  if (!(fontHeight > 0) || Math.abs(dx * -uy + dy * ux) > fontHeight * 0.2) return false;
  const projectedGap = dx * ux + dy * uy - previous.width;
  const characterWidth = Math.min(
    previous.width / Array.from(previous.str).length,
    current.width / Array.from(current.str).length,
  );
  return projectedGap > Math.max(0.8, fontHeight * 0.12, characterWidth * 0.35);
}

export function markPdfTextStyles(page, textContent, textDivs) {
  const textItems = [];
  const artifacts = new Set();
  const markedContent = [];
  for (const item of textContent.items) {
    if (typeof item.str === 'string') {
      textItems.push(item);
      if (markedContent.at(-1)) artifacts.add(item);
    } else if (item.type === 'beginMarkedContent' || item.type === 'beginMarkedContentProps') {
      markedContent.push(item.tag === 'Artifact' || markedContent.at(-1));
    } else if (item.type === 'endMarkedContent') {
      markedContent.pop();
    }
  }
  const viewport = page.getViewport?.({ scale: 1 });
  const bodyItems = textItems.filter(item => !artifacts.has(item));
  const heights = bodyItems.map(item => Math.abs(item.height || 0)).filter(height => height > 0)
    .sort((a, b) => a - b);
  const typicalHeight = heights[Math.floor(heights.length / 2)] || 0;
  const leftMargin = Math.min(...bodyItems.filter(item =>
    item.transform?.length >= 6 && item.height >= typicalHeight * 0.85 &&
    (!viewport || item.transform[4] < viewport.width * 0.4))
    .map(item => item.transform[4]));
  const cache = new Map();
  textItems.forEach((item, index) => {
    const span = textDivs[index];
    if (!span) return;
    let traits = cache.get(item.fontName);
    if (!traits) {
      let font;
      try {
        font = page.commonObjs?.get(item.fontName);
      } catch {
        // Some PDFs lack readable font metadata; leave them as plain text.
      }
      traits = fontTraits(font, textContent.styles?.[item.fontName]);
      cache.set(item.fontName, traits);
    }
    span.dataset.markdownItem = 'true';
    if (artifacts.has(item)) span.dataset.markdownArtifact = 'true';
    if (viewport && item.transform?.length >= 6) {
      const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
      span.dataset.markdownXRatio = String(x / viewport.width);
      span.dataset.markdownYRatio = String(y / viewport.height);
      if (viewport.rotation % 180 === 0 && Math.abs(item.transform[1]) < Math.abs(item.transform[0]) * 0.1) {
        span.dataset.markdownGeometry = [x, y, item.width, item.height].join(',');
      }
      const previousBody = textItems.slice(0, index).reverse().find(candidate =>
        !artifacts.has(candidate) && candidate.str.trim() && candidate.height >= typicalHeight * 0.85 &&
        candidate.transform?.length >= 6);
      const indent = item.transform[4] - leftMargin;
      const baselineDifference = previousBody ? previousBody.transform[5] - item.transform[5] : Infinity;
      if (!artifacts.has(item) && baselineDifference > typicalHeight * 1.4 &&
            indent > typicalHeight * 2.5 && indent < typicalHeight * 5.5 &&
            item.height >= typicalHeight * 0.85) {
        span.dataset.markdownParagraphStart = 'true';
      }
      if (previousBody) {
        const superscriptRise = item.transform[5] - previousBody.transform[5];
        const precedingRight = previousBody.transform[4] + (previousBody.width || 0);
        if (item.height > 0 && item.height < typicalHeight * 0.83 &&
            /^[\dlI|sS]{1,3}$/.test(item.str.trim()) &&
            superscriptRise > typicalHeight * 0.2 && superscriptRise < typicalHeight &&
            Math.abs(item.transform[4] - precedingRight) < typicalHeight) {
          span.dataset.markdownSuperscript = 'true';
        }
      }
    }
    const previousText = textItems.slice(0, index).reverse().find(candidate =>
      !artifacts.has(candidate) && candidate.str.trim() && candidate.transform?.length >= 6);
    // Tight newspaper-style leading can move a line by only one text-height.
    // Only join within the same column; moving right into another column is
    // not a wrapped continuation of the previous line.
    const wrappedLine = previousText && item.transform?.length >= 6 &&
      previousText.transform[5] - item.transform[5] > typicalHeight * 0.8 &&
      previousText.transform[5] - item.transform[5] < typicalHeight * 3.5 &&
      item.transform[4] - previousText.transform[4] < typicalHeight * 6 &&
      !span.dataset.markdownParagraphStart;
    if (wrappedLine && /[-\u00ad]\s*$/u.test(previousText.str) && item.str.trim()) {
      span.dataset.markdownWrapBefore = 'true';
    }
    if (hasPdfWordGap(textItems[index - 1], item) || (wrappedLine &&
        !/[-\s\u00ad]$/u.test(previousText.str) && !/^\s/.test(item.str))) {
      span.dataset.markdownSpaceBefore = 'true';
    }
    if (traits.bold) span.dataset.markdownBold = 'true';
    if (traits.italic) span.dataset.markdownItalic = 'true';
    if (item.hasEOL) span.dataset.markdownEol = 'true';
  });
}

// PDF.js discards marked-content /ActualText from getTextContent(), but its
// structure tree exposes paragraph roles and MCIDs. The enhancer emits one
// marked-content group per logical paragraph, including the original line runs.
const semanticBlockRole = /^(?:P|H[1-6]|L|LI|LBody|BlockQuote|Caption)$/;

export function structureContentOrder(tree) {
  const ordered = new Map();
  let blockNumber = 0;
  let leafNumber = 0;
  let tableNumber = 0;
  let rowNumber = 0;
  let cellNumber = 0;
  const walk = (node, block = null, table = null) => {
    if (!node) return;
    if (node.type === 'content') {
      if (typeof node.id === 'string' && !ordered.has(node.id)) {
        ordered.set(node.id, {
          order: leafNumber++, block: block?.number ?? null, role: block?.role ?? null,
          tableCell: table?.cell == null ? null : table,
        });
      }
      return;
    }
    // A new semantic block, not a typographical line, is a paragraph break.
    const isBlock = semanticBlockRole.test(node.role || '');
    const nextBlock = isBlock ? { number: blockNumber++, role: node.role } : block;
    let nextTable = table;
    if (node.role === 'Table') nextTable = { table: tableNumber++ };
    if (table && node.role === 'TR') nextTable = { table: table.table, row: rowNumber++ };
    if (table?.row != null && (node.role === 'TD' || node.role === 'TH')) {
      nextTable = { ...table, cell: cellNumber++, header: Number(node.role === 'TH') };
    }
    for (const child of node.children || []) walk(child, nextBlock, nextTable);
  };
  walk(tree);
  return ordered;
}

export function markPdfTextStructure(textLayer, tree, textContent) {
  const order = structureContentOrder(tree);
  // A form XObject can expose marked-content IDs and roles in the text layer
  // even when PDF.js omits its paragraphs from the page's structure tree.
  const markedBlocks = new Map();
  for (const item of textContent?.items || []) {
    if (item.type === 'beginMarkedContentProps' && item.id && semanticBlockRole.test(item.tag || '')) {
      markedBlocks.set(item.id, { block: `marked:${item.id}`, role: item.tag });
    }
  }
  for (const wrapper of textLayer.querySelectorAll('.markedContent[id]')) {
    const content = order.get(wrapper.id);
    const marked = content?.block != null ? content : markedBlocks.get(wrapper.id);
    if (!content && !marked) continue;
    for (const span of wrapper.querySelectorAll('[data-markdown-item]')) {
      if (content) span.dataset.copyOrder = String(content.order);
      if (content?.tableCell) {
        const { table, row, cell, header } = content.tableCell;
        span.dataset.markdownTableCell = [table, row, cell, header].join(',');
      }
      if (marked) {
        span.dataset.copyBlock = String(marked.block);
        span.dataset.copyRole = marked.role;
      }
    }
  }
  return order.size;
}

function escapeMarkdown(value) {
  return value.replace(/([\\*_\[\]])/g, '\\$1').replaceAll(String.fromCharCode(96), '\\' + String.fromCharCode(96));
}

// Use the same recovered text and escaping as selection-based footnote copy.
// A footnote can continue across multiple pages and must remain one definition.
export function footnoteToMarkdown(note) {
  if (!Number.isSafeInteger(note?.number) || note.number <= 0 ||
      typeof note.text !== 'string' || !note.text.trim()) return null;
  return '[^' + note.number + ']: ' + escapeMarkdown(note.text.trim());
}

function formatRun(run) {
  if (!run.bold && !run.italic) return escapeMarkdown(run.text);
  const leading = run.text.match(/^\s*/u)[0];
  const trailing = run.text.match(/\s*$/u)[0];
  const content = run.text.slice(leading.length, run.text.length - trailing.length);
  if (!content) return escapeMarkdown(run.text);
  const escaped = escapeMarkdown(content);
  const formatted = run.bold && run.italic ? '**_' + escaped + '_**'
    : run.bold ? '**' + escaped + '**' : '_' + escaped + '_';
  return leading + formatted + trailing;
}

function startsParagraph(run, previous, reflow) {
  if (!previous) return false;
  if (run.newPage) return !reflow || !run.joinPreviousPage;
  return run.newParagraph || (reflow && run.block != null &&
    previous.block != null && run.block !== previous.block);
}

// PDF.js exposes a page-local structure tree, so matching paragraph IDs from
// adjacent pages do not establish identity. Join only an unfinished passage
// without a new block/heading, indentation, or table-cell boundary.
function canJoinPage(previous, run) {
  return previous && run.page !== previous.page &&
    (!previous.pageNumber || !run.pageNumber || run.pageNumber === previous.pageNumber + 1) &&
    !run.paragraphStart && !run.newParagraph && !run.superscript &&
    !previous.tableCell && !run.tableCell &&
    (!previous.role || previous.role === 'P') && (!run.role || run.role === 'P') &&
    previous.text.trim() && run.text.trim() &&
    !/[.!?:][\s"'’”)]*$/u.test(previous.text.trimEnd());
}

// A PDF line is not necessarily a paragraph. Tagged P content identifies
// where PDF.js line breaks can be replaced with spaces without guessing.
export function markdownFromRuns(runs, { markdown = true, reflow = true } = {}) {
  const parts = [];
  let current = null;
  let previous = null;
  const flush = () => {
    if (!current) return;
    parts.push(markdown ? formatRun(current) : current.text);
    current = null;
  };
  for (const run of reflow ? repairCopiedRuns(runs).runs : runs) {
    if (!run.text) continue;
    if (markdown && run.footnoteReference) {
      if (current) current.text = current.text.replace(/\s+$/, '');
      flush();
      // Trailing PDF spaces may be isolated in a differently styled text run.
      while (parts.length) {
        const trimmed = parts.at(-1).replace(/\s+$/, '');
        if (trimmed) {
          parts[parts.length - 1] = trimmed;
          break;
        }
        parts.pop();
      }
      if (startsParagraph(run, previous, reflow)) parts.push('\n\n');
      parts.push(String(run.footnoteReference).replace(/\d/g, digit => '⁰¹²³⁴⁵⁶⁷⁸⁹'[Number(digit)]));
      previous = run;
      continue;
    }
    let separator = '';
    if (previous) {
      if (startsParagraph(run, previous, reflow)) {
        separator = '\n\n';
      } else if (run.newPage && run.joinPreviousPage) {
        separator = run.joinWithoutSpace ? '' : ' ';
      } else if (run.newLine) {
        separator = reflow && run.role === 'P' && previous.role === 'P' &&
          run.block !== null && run.block === previous.block ? ' ' : '\n';
      }
    }
    if (!separator && previous && run.spaceBefore) separator = ' ';
    if (separator === ' ') {
      // Keep a single Markdown emphasis span across soft line wraps.
      const adjacentSpace = /\s$/.test(current?.text ?? parts.at(-1) ?? '') || /^\s/.test(run.text);
      if (current && current.bold === !!run.bold && current.italic === !!run.italic) {
        if (!adjacentSpace) current.text += ' ';
      } else {
        flush();
        if (!adjacentSpace) parts.push(' ');
      }
    } else if (separator) {
      flush();
      parts.push(separator);
    }
    if (current && current.bold === !!run.bold && current.italic === !!run.italic) {
      current.text += run.text;
    } else {
      flush();
      current = { text: run.text, bold: !!run.bold, italic: !!run.italic };
    }
    previous = run;
  }
  flush();
  return parts.join('').trim();
}

function selectedSpanText(span, selection, doc) {
  let found = false;
  let output = '';
  const walker = doc.createTreeWalker(span, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    for (let index = 0; index < selection.rangeCount; index += 1) {
      const range = selection.getRangeAt(index);
      try {
        if (!range.intersectsNode(node)) continue;
        const start = range.startContainer === node ? range.startOffset : 0;
        const end = range.endContainer === node ? range.endOffset : node.textContent.length;
        if (end > start) {
          output += node.textContent.slice(start, end);
          found = true;
        }
      } catch {
        // Page rerenders may invalidate selection ranges mid-copy.
      }
    }
  }
  return found ? output : null;
}

function inPdfTextLayer(node, root) {
  const element = node?.nodeType === 1 ? node : node?.parentElement;
  const layer = element?.closest?.('.text-layer');
  return !!layer && root.contains(layer);
}

function footnoteAtPosition(run, footnotes) {
  if (!Number.isInteger(run.pageNumber) || !Number.isFinite(run.xRatio) ||
      !Number.isFinite(run.yRatio)) return null;
  return footnotes.find(note =>
    note.highlightRegions?.some(region => region.pageNumber === run.pageNumber &&
      run.xRatio >= region.left - 0.003 &&
      run.xRatio <= region.left + region.width + 0.003 &&
      run.yRatio >= region.top - 0.003 &&
      run.yRatio <= region.top + region.height + 0.003)) || null;
}

function footnoteMarkdown(note, runs = []) {
  // Keep the recovered text (which repairs OCR labels and line wraps), and
  // transfer font styles from the full note, including unselected text spans.
  const text = note.text.trim().replace(/\s+/gu, ' ');
  const styled = [];
  let cursor = 0;
  for (const run of runs) {
    const content = run.text.trim().replace(/\s+/gu, ' ');
    if (!content || run.superscript || (!cursor && content === String(note.number))) continue;
    const start = text.indexOf(content, cursor);
    if (start < 0) continue;
    if (start > cursor) styled.push({ text: text.slice(cursor, start) });
    styled.push({ text: content, bold: run.bold, italic: run.italic });
    cursor = start + content.length;
  }
  if (cursor < text.length) styled.push({ text: text.slice(cursor) });
  return markdownFromRuns(styled);
}

function tableContext(runs) {
  const visible = runs.filter(run => !run.artifact);
  return visible.map((run, index) => {
    const previous = visible[index - 1];
    if (!previous || !(Math.abs(run.y - previous.y) <= Math.min(run.height, previous.height) * 0.35)) return run;
    const gap = run.x - previous.x - previous.width;
    return { ...run, newLine: false, spaceBefore: run.spaceBefore || gap > Math.max(0.7, run.height * 0.12) };
  });
}

export function selectionToMarkdown(root, selection, doc = document,
    { markdown = true, reflow = true, footnotes = [] } = {}) {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0 ||
      !inPdfTextLayer(selection.anchorNode, root) ||
      !inPdfTextLayer(selection.focusNode, root)) return null;

  const selected = [];
  const noteRuns = new Map();
  let precedingSelection = null;
  for (const span of root.querySelectorAll('.text-layer [data-markdown-item]')) {
    const page = span.closest('.page');
    if (!page) continue;
    const [x, y, width, height] = span.dataset.markdownGeometry?.split(',').map(Number) ?? [];
    const run = {
      bold: span.dataset.markdownBold === 'true',
      italic: span.dataset.markdownItalic === 'true',
      spaceBefore: span.dataset.markdownSpaceBefore === 'true',
      wrapBefore: span.dataset.markdownWrapBefore === 'true',
      page,
      pageNumber: Number(page.dataset?.page) || null,
      xRatio: Number(span.dataset.markdownXRatio),
      yRatio: Number(span.dataset.markdownYRatio),
      x, y, width, height,
      tableCell: span.dataset.markdownTableCell?.split(',').map(Number),
      artifact: span.dataset.markdownArtifact === 'true',
      superscript: span.dataset.markdownSuperscript === 'true',
      paragraphStart: span.dataset.markdownParagraphStart === 'true',
      eol: span.dataset.markdownEol === 'true',
      block: span.dataset.copyBlock === undefined ? null : span.dataset.copyBlock,
      role: span.dataset.copyRole ?? null,
      order: span.dataset.copyOrder === undefined ? null : Number(span.dataset.copyOrder),
    };
    if (markdown) {
      const note = footnoteAtPosition(run, footnotes);
      if (note) {
        if (!noteRuns.has(note)) noteRuns.set(note, []);
        noteRuns.get(note).push({ ...run, text: span.textContent || '' });
      }
    }
    const text = selectedSpanText(span, selection, doc);
    if (text !== null) selected.push({ ...run, text });
    // A selection ending at the sentence's punctuation often stops just
    // before its raised citation. Include that adjacent marker only when
    // the selection reaches the end of the preceding text span.
    else if (markdown && run.superscript && precedingSelection?.complete &&
        precedingSelection.page === page && !footnoteAtPosition(run, footnotes)) {
      selected.push({ ...run, text: span.textContent || '' });
    }
    precedingSelection = text !== null ? {
      page, complete: !!text.trim() && (span.textContent || '').endsWith(text),
    } : null;
  }
  if (!selected.length) return null;
  // Explicit artifact-only selections remain copyable. In a reflowed mixed
  // selection, omit only PDF-tagged artifacts, never guessed running headers.
  const hasBody = selected.some(run => !run.artifact && run.text.trim());
  const visible = reflow && hasBody ? selected.filter(run => !run.artifact) : selected;
  const removedArtifacts = visible.length !== selected.length;
  // Structure IDs and order counters start over on each page. Preserve
  // document page order and reorder only fully tagged selections within a page.
  const pageRuns = new Map();
  for (const run of visible) {
    if (!pageRuns.has(run.page)) pageRuns.set(run.page, []);
    pageRuns.get(run.page).push(run);
  }
  const ordered = [...pageRuns.values()].flatMap(runs =>
    runs.every(run => run.order !== null && Number.isFinite(run.order))
      ? runs.sort((a, b) => a.order - b.order) : runs);
  // A selection consisting only of footnote text must copy those exact
  // selected spans, not replace them with an indexed, numbered definition.
  const noteOnlySelection = markdown && ordered.every(run => footnoteAtPosition(run, footnotes));
  const selectedNotes = new Set();
  const body = markdown && !noteOnlySelection ? ordered.filter(run => {
    const note = footnoteAtPosition(run, footnotes);
    if (!note) return true;
    selectedNotes.add(note);
    return false;
  }) : ordered;
  let previous = null;
  let structuredParagraph = false;
  const runs = [];
  let lastText = null;
  // Trim only the incidental whitespace at a joined page boundary; keep
  // normal intra-page whitespace and explicit paragraph delimiters unchanged.
  for (const run of body) {
    const reference = markdown && !noteOnlySelection && run.superscript ? footnotes.find(note =>
      note.pageNumber === run.pageNumber &&
      String(note.number) === run.text.trim().replace(/[lI|]/g, '1').replace(/[sS]/g, '5')) : null;
    const result = {
      ...run,
      newPage: previous !== null && run.page !== previous.page,
      newParagraph: previous !== null && run.page === previous.page &&
        run.paragraphStart && run.block === null,
      footnoteReference: reference?.number,
      footnote: reference,
      newLine: previous?.eol === true,
    };
    if (reflow && !noteOnlySelection && !run.artifact && canJoinPage(lastText, result)) {
      for (let index = runs.length - 1; index >= 0; index--) {
        runs[index].text = runs[index].text.trimEnd();
        if (runs[index].text) break;
      }
      result.text = result.text.trimStart();
      result.newPage = true;
      result.joinPreviousPage = true;
    }
    if (run.role === 'P') structuredParagraph = true;
    previous = result;
    if (result.text.trim() && !result.superscript) lastText = result;
    runs.push(result);
  }
  // Preserve native plain text when no reflow or artifact removal is needed.
  if (!markdown && !structuredParagraph && !removedArtifacts &&
      !runs.some(run => run.joinPreviousPage) && !(reflow && repairCopiedRuns(runs).changed)) return null;
  if (!markdown || noteOnlySelection) return markdownFromRuns(runs, { markdown, reflow });
  // Use the already-recovered footnote index text. In older OCR PDFs the
  // printed numeric label may be read as punctuation or omitted altogether.
  const definition = note => '[' + note.number + ']: ' + footnoteMarkdown(note, noteRuns.get(note));
  const table = markdownTableFromRuns(runs);
  const formattedRuns = table ? [
    ...tableContext(runs.slice(0, table.first)),
    { table: table.text, newParagraph: true },
    ...tableContext(runs.slice(table.last + 1)).map((run, index) =>
      index === 0 ? { ...run, newParagraph: true } : run),
  ] : runs;
  const paragraphs = [];
  for (const run of formattedRuns) {
    if (run.text === '') continue;
    const paragraph = paragraphs.at(-1);
    if (!paragraph || startsParagraph(run, paragraph.at(-1), reflow)) paragraphs.push([run]);
    else paragraph.push(run);
  }
  const emittedNotes = new Set();
  const output = [];
  for (const paragraph of paragraphs) {
    output.push(paragraph[0].table || markdownFromRuns(paragraph, { markdown, reflow }));
    for (const run of paragraph) {
      if (!run.footnote || emittedNotes.has(run.footnote)) continue;
      output.push(definition(run.footnote));
      emittedNotes.add(run.footnote);
    }
  }
  // Retain explicitly selected notes even when their citation is outside the
  // selection, without duplicating notes already included with a paragraph.
  for (const note of selectedNotes) {
    if (!emittedNotes.has(note)) output.push(definition(note));
  }
  return output.filter(Boolean).join('\n\n');
}

export function installMarkdownCopy(root, markdownToggle, doc = document,
    paragraphToggle = null, autoCopyToggle = null) {
  if (!root || !markdownToggle) return;
  let indexedFootnotes = [];
  doc.defaultView?.addEventListener('pdf-viewer-footnotes-indexed', event => {
    if (Array.isArray(event.detail)) indexedFootnotes = event.detail;
  });
  doc.addEventListener('copy', event => {
    if (!event.clipboardData) return;
    const markdown = markdownToggle.checked;
    const reflow = paragraphToggle?.checked !== false;
    if (!markdown && !reflow) return;
    const copied = selectionToMarkdown(root, doc.getSelection(), doc, { markdown, reflow, footnotes: indexedFootnotes });
    if (!copied) return;
    event.clipboardData.setData('text/plain', copied);
    if (markdown) event.clipboardData.setData('text/markdown', copied);
    event.preventDefault();
  });

  if (!autoCopyToggle) return;

  let startedInPdf = false;
  doc.addEventListener('pointerdown', event => {
    // Only deliberate primary-button selections originating in the PDF text
    // layer can trigger automatic copying, never links or toolbar controls.
    startedInPdf = event.button === 0 && inPdfTextLayer(event.target, root);
  });
  doc.addEventListener('pointercancel', () => { startedInPdf = false; });
  doc.defaultView?.addEventListener('blur', () => { startedInPdf = false; });
  doc.addEventListener('pointerup', () => {
    const fromPdf = startedInPdf;
    startedInPdf = false;
    if (!fromPdf || !autoCopyToggle.checked) return;

    // The selection module finishes settling endpoints (including trailing
    // punctuation) in its own pointerup handler. Copy after all handlers run.
    queueMicrotask(() => {
      const selection = doc.getSelection();
      if (!selection || selection.isCollapsed || !selection.rangeCount ||
          !inPdfTextLayer(selection.anchorNode, root) ||
          !inPdfTextLayer(selection.focusNode, root) ||
          !selection.toString().trim()) return;

      // Trigger the same 'copy' event as Ctrl/Cmd+C: existing Markdown,
      // paragraph reflow, and footnote logic all remain authoritative.
      try {
        if (doc.execCommand('copy')) return;
      } catch {
        // Some embedded viewers deny execCommand; try clipboardWrite instead.
      }

      const markdown = markdownToggle.checked;
      const reflow = paragraphToggle?.checked !== false;
      const text = ((markdown || reflow) && selectionToMarkdown(root, selection, doc,
        { markdown, reflow, footnotes: indexedFootnotes })) || selection.toString();
      const clipboard = doc.defaultView?.navigator?.clipboard;
      if (clipboard?.writeText) {
        void clipboard.writeText(text).catch(() => {
          doc.defaultView?.dispatchEvent(new CustomEvent('pdf-viewer-toast', {
            detail: { message: 'Unable to copy selected text' },
          }));
        });
      } else {
        doc.defaultView?.dispatchEvent(new CustomEvent('pdf-viewer-toast', {
          detail: { message: 'Unable to copy selected text' },
        }));
      }
    });
  });
}
