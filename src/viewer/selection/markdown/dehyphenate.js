import englishWords from "../../../../node_modules/an-array-of-english-words/index.json" with { type: "json" };

let dictionary;
// A real compound can also have a closed spelling. Preserve established
// prefix forms and any compound whose two components are both words.
const compoundPrefixes = new Set([
  "anti", "bi", "co", "counter", "de", "ex", "extra", "inter", "intra",
  "mid", "multi", "non", "post", "pre", "pro", "re", "semi", "sub", "super",
  "trans", "ultra", "un", "vice",
]);

function isDiscretionary(left, right, hyphen) {
  if (hyphen === "\u00ad") return true;
  const first = left.toLowerCase();
  const last = right.toLowerCase();
  if (compoundPrefixes.has(first)) return false;
  dictionary ??= new Set(englishWords);
  return dictionary.has(first + last) &&
    (!dictionary.has(first) || !dictionary.has(last));
}

// Work on complete prose tokens, not URL paths, email addresses, citations,
// identifiers, or multi-hyphen compounds. OCR may already have flattened
// the original line wrap, so require lexical evidence before removing "-".
function repairInline(text) {
  return text.replace(/\S+/gu, token => {
    const match = token.match(/^([("'“‘\[]*)([A-Za-z]{2,})([-\u00ad])([a-z]{2,})([)"'”’\].,;:!?]*)$/u);
    if (!match) return token;
    const [, opening, left, hyphen, right, closing] = match;
    return isDiscretionary(left, right, hyphen)
      ? opening + left + right + closing : token;
  });
}

export function repairCopiedRuns(runs) {
  let changed = false;
  const repaired = [];
  let previous = null;
  for (const original of runs) {
    const run = { ...original, text: repairInline(original.text || "") };
    if (run.text !== original.text && original.text) changed = true;
    const sameBlock = previous && !run.newPage && run.block != null && run.block === previous.block &&
      run.role === "P" && previous.role === "P";
    const separateBlock = previous && !run.newPage && run.block != null && previous.block != null &&
      run.block !== previous.block;
    if (previous && (!run.newPage || run.joinPreviousPage) && !run.newParagraph && !separateBlock &&
        !previous.footnoteReference && !run.footnoteReference &&
        (run.wrapBefore || run.newLine || run.joinPreviousPage)) {
      const left = previous.text.match(/(?:^|\s|[("'“‘\[])([A-Za-z]{2,})([-\u00ad])\s*$/u);
      const right = run.text.match(/^\s*([a-z]{2,})(?=$|[\s)"'”’\].,;:!?])/u);
      if (left && right) {
        const removeHyphen = isDiscretionary(left[1], right[1], left[2]);
        // If the line geometry or semantic paragraph confirms continuity,
        // join even genuine hyphenated compounds, retaining their hyphen.
        if (removeHyphen || run.wrapBefore || sameBlock || run.joinPreviousPage) {
          previous.text = previous.text.trimEnd();
          if (removeHyphen) previous.text = previous.text.slice(0, -1);
          run.text = run.text.trimStart();
          run.newLine = false;
          run.spaceBefore = false;
          if (run.joinPreviousPage) run.joinWithoutSpace = true;
          changed = true;
        }
      }
    }
    repaired.push(run);
    if (run.text) previous = run;
  }
  return { runs: repaired, changed };
}
