import assert from 'node:assert/strict';
import test from 'node:test';
import { pdfTextFragmentFromUrl, pdfTextFragmentUrl, sectionTextFragment } from '../../src/viewer/sharing/text-fragment.js';

test('a unique selectable title creates an encoded, page-qualified PDF highlight link', () => {
  const fragment = sectionTextFragment('  Part A – Fees & waiver  ', 9, [
    {str: 'Part A – Fees'}, {str: '& waiver'}, {str: 'Body text'},
  ]);
  assert.deepEqual(fragment, {text: 'Part A – Fees & waiver', pageNumber: 9});
  const url = pdfTextFragmentUrl('https://example.test/document.pdf?rev=1#page=2', fragment.text, fragment.pageNumber);
  assert.match(url, /document\.pdf\?rev=1#page=9:~:text=/);
  assert.deepEqual(pdfTextFragmentFromUrl(url), fragment);
});

test('missing and ambiguous title text leaves navigation page-only', () => {
  assert.equal(sectionTextFragment('Scanned heading', 3, []), null);
  assert.equal(sectionTextFragment('Overview', 3, [{str: 'Overview'}, {str: 'Overview'}]), null);
  assert.equal(sectionTextFragment('Overview', -1, [{str: 'Overview'}]), null);
  assert.equal(pdfTextFragmentUrl('javascript:alert(1)', 'Overview', 3), null);
});
