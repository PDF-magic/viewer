import assert from 'node:assert/strict';
import test from 'node:test';
import { trailingPunctuationOffsets, shouldIncludeTrailingPunctuation, snapWordOffset, snapDraggedWords } from '../../src/viewer/selection/terminal-punctuation.js';

const rect = { left: 97, right: 103, top: 30, bottom: 42, width: 6, height: 12 };
const opts = { offsets: { start: 5, end: 6 }, focusOffset: 5, forward: true, y: 35, rect };

test('recognizes final stops, questions, ellipses, closing quotes and trailing spaces', () => {
  assert.deepEqual(trailingPunctuationOffsets('Hello.'), { start: 5, end: 6 });
  assert.deepEqual(trailingPunctuationOffsets('Really?”  '), { start: 6, end: 8 });
  assert.deepEqual(trailingPunctuationOffsets('Wait...'), { start: 4, end: 7 });
  assert.deepEqual(trailingPunctuationOffsets('Yes!'), { start: 3, end: 4 });
  assert.deepEqual(trailingPunctuationOffsets('Hello'), null);
  assert.deepEqual(trailingPunctuationOffsets('Hello. Next'), null);
});

test('snaps when the pointer reaches terminal punctuation rather than passing it', () => {
  assert.equal(shouldIncludeTrailingPunctuation({ ...opts, x: 97 }), true);
  assert.equal(shouldIncludeTrailingPunctuation({ ...opts, x: 99 }), true);
  assert.equal(shouldIncludeTrailingPunctuation({ ...opts, x: 95.9 }), true);
});

test('a deliberate stop before the period leaves punctuation unselected', () => {
  assert.equal(shouldIncludeTrailingPunctuation({ ...opts, x: 95 }), false);
  assert.equal(shouldIncludeTrailingPunctuation({ ...opts, x: 88 }), false);
});

test('does not alter reverse drags, other characters, or other lines', () => {
  assert.equal(shouldIncludeTrailingPunctuation({ ...opts, x: 99, forward: false }), false);
  assert.equal(shouldIncludeTrailingPunctuation({ ...opts, x: 99, focusOffset: 3 }), false);
  assert.equal(shouldIncludeTrailingPunctuation({ ...opts, x: 99, focusOffset: 6 }), false);
  assert.equal(shouldIncludeTrailingPunctuation({ ...opts, x: 99, y: 50 }), false);
  assert.equal(shouldIncludeTrailingPunctuation({ ...opts, x: 99, rect: { ...rect, width: 0, right: 97 } }), false);
});

test('snaps partial words, including punctuation, without crossing a space', () => {
  assert.equal(snapWordOffset('Original response.” Next', 4, true), 0);
  assert.equal(snapWordOffset('Original response.” Next', 13, false), 19);
  assert.equal(snapWordOffset('Original response.” Next', 17, false), 17);
  assert.equal(snapWordOffset('Original response.” Next', 20, true), 20);
  assert.equal(snapWordOffset('García’s!', 3, false), 9);
  assert.equal(snapWordOffset('cafe\u0301!', 2, false), 6);
});

test('preserves backward drag order and checks that both endpoints belong to PDF text', () => {
  const text = textContent => ({
    nodeType: 3, textContent, length: textContent.length,
    parentElement: { closest: () => null },
  });
  const left = text('First word');
  const right = text('Final word?!');
  const calls = [];
  const selection = {
    isCollapsed: false, rangeCount: 1,
    anchorNode: right, anchorOffset: 9,
    focusNode: left, focusOffset: 2,
    getRangeAt: () => ({startContainer: left, startOffset: 2}),
    setBaseAndExtent: (...args) => calls.push(args),
  };
  snapDraggedWords(selection);
  assert.equal(calls.length, 0);
  left.parentElement.closest = right.parentElement.closest = selector =>
    selector.startsWith('.text-layer span') ? {} : null;
  snapDraggedWords(selection);
  assert.deepEqual(calls, [[right, 12, left, 0]]);
  selection.isCollapsed = true;
  snapDraggedWords(selection);
  assert.equal(calls.length, 1);
});
