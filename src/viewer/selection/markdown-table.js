function cellText(runs, reflow = false) {
  return runs.map((run, index) => {
    const previous = runs[index - 1];
    const separated = previous && (run.x - previous.x - previous.width > Math.max(0.7, run.height * 0.12) ||
      (reflow && (previous.eol || run.spaceBefore)));
    return (separated ? ' ' : '') + run.text;
  }).join('').trim().replace(/\s+/gu, ' ');
}

function visualRows(runs) {
  const positioned = runs.filter(run => !run.artifact && run.text.trim() &&
    Number.isFinite(run.x) && Number.isFinite(run.y) && run.width > 0 && run.height > 0);
  const heights = positioned.map(run => run.height).sort((a, b) => a - b);
  const height = heights[Math.floor(heights.length / 2)];
  const rows = [];
  for (const run of positioned.sort((a, b) => a.y - b.y)) {
    const row = rows.at(-1);
    if (row && run.y - row.y <= height * 0.35) row.runs.push(run);
    else rows.push({ y: run.y, runs: [run] });
  }
  for (const row of rows) {
    row.runs.sort((a, b) => a.x - b.x);
    const cells = [];
    for (const run of row.runs) {
      const previous = cells.at(-1)?.at(-1);
      if (previous && run.x - previous.x - previous.width <= height * 1.7) cells.at(-1).push(run);
      else cells.push([run]);
    }
    row.cells = cells.map(cell => ({
      x: cell[0].x,
      center: (cell[0].x + cell.at(-1).x + cell.at(-1).width) / 2,
      text: cellText(cell),
    }));
  }
  return { rows, height };
}

function matchingRows(rows, headerIndex, hasLabelHeader, height) {
  const header = rows[headerIndex].cells;
  const columns = header.slice(hasLabelHeader ? 1 : 0);
  if (!columns.length) return [];
  const spacing = Math.min(...header.slice(1).map((cell, index) => cell.center - header[index].center));
  if (spacing < height * 4) return [];
  const labelLimit = columns[0].center - spacing * 0.45;
  const matches = [];
  let lastY = rows[headerIndex].y;
  let continuation;
  for (const row of rows.slice(headerIndex + 1)) {
    if (row.y - lastY > height * 4) break;
    const [label, ...values] = row.cells;
    const aligned = label.x < labelLimit && values.length === columns.length &&
      values.every((cell, index) => /^(?:[^\p{L}\d]*\d)/u.test(cell.text) &&
        Math.abs(cell.center - columns[index].center) <= spacing * 0.32);
    if (aligned) {
      const wrapped = continuation && row.y - continuation.y <= height * 1.4;
      const labelText = wrapped ? `${continuation.text} ${label.text}` : label.text;
      matches.push({ cells: [labelText, ...values.map(cell => cell.text)], row, before: wrapped ? continuation.row : null });
      continuation = null;
    } else if (!continuation && label.x < labelLimit && !values.some(cell => /\d/u.test(cell.text))) {
      const labelRuns = row.runs.filter(run => run.x < labelLimit);
      continuation = { y: row.y, text: cellText(labelRuns), row };
    } else {
      break;
    }
    lastY = row.y;
  }
  return matches;
}

function pipeTable(header, rows) {
  const table = [header, header.map(() => '---'), ...rows];
  return table.map(cells => `| ${cells.map(cell => cell.replace(/([\\|])/g, '\\$1')).join(' | ')} |`).join('\n');
}

function taggedTable(runs) {
  const first = runs.findIndex(run => run.tableCell);
  if (first < 0) return null;
  const table = runs[first].tableCell[0];
  const rows = new Map();
  let last = first;
  for (; runs[last]?.tableCell?.[0] === table && runs[last].page === runs[first].page; last += 1) {
    const run = runs[last];
    const [, row, cell, header] = run.tableCell;
    if (!rows.has(row)) rows.set(row, new Map());
    const cells = rows.get(row);
    if (!cells.has(cell)) cells.set(cell, { header, runs: [] });
    cells.get(cell).runs.push(run);
  }
  const grid = [...rows.values()].map(cells => [...cells.values()]);
  const columns = grid[0].length;
  if (grid.length < 2 || columns < 2 || grid.some(row => row.length !== columns)) return null;
  const textRow = row => row.map(cell => cellText(cell.runs, true));
  const header = grid[0].some(cell => cell.header) ? textRow(grid.shift()) : Array(columns).fill('');
  return { first, last: last - 1, text: pipeTable(header, grid.map(textRow)) };
}

// Scans often tag an entire table as one Div. Use the printed baselines and
// repeated numeric column alignment to recover cells from the selected text.
export function markdownTableFromRuns(runs) {
  const tagged = taggedTable(runs);
  if (tagged) return tagged;
  if (!runs.length || runs.some(run => run.page !== runs[0].page)) return null;
  const { rows, height } = visualRows(runs);
  const indices = new Map(runs.map((run, index) => [run, index]));
  for (const [index, row] of rows.entries()) {
    if (row.cells.length < 2) continue;
    for (const hasLabelHeader of [false, true]) {
      const body = matchingRows(rows, index, hasLabelHeader, height);
      if (body.length < 2) continue;
      const header = row.cells.map(cell => cell.text);
      if (!hasLabelHeader) header.unshift('');
      const sourceRows = [row, ...body.flatMap(entry => entry.before ? [entry.before, entry.row] : [entry.row])];
      const sourceIndices = sourceRows.flatMap(entry => entry.runs.map(run => indices.get(run)));
      const first = Math.min(...sourceIndices);
      const last = Math.max(...sourceIndices);
      const included = new Set(sourceIndices);
      if (runs.slice(first, last + 1).some((run, offset) =>
        !run.artifact && run.text.trim() && !included.has(first + offset))) continue;
      return { first, last, text: pipeTable(header, body.map(entry => entry.cells)) };
    }
  }
  return null;
}
