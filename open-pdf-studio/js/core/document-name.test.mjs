import assert from 'node:assert/strict';
import test from 'node:test';

import { documentName, rememberDocumentName, isContentUri, exportFileName, mimeTypeFor as mimeOf } from './document-name.js';

test('a path is named by its last segment, as before', () => {
  assert.equal(documentName('C:\\plans\\A-101.pdf'), 'A-101.pdf');
  assert.equal(documentName('/home/u/plans/A-101.pdf'), 'A-101.pdf');
  assert.equal(documentName(''), '');
});

test('a content URI is named by the name the provider gave', () => {
  const uri = 'content://com.android.providers.downloads.documents/document/msf%3A1000';
  assert.ok(isContentUri(uri));
  assert.equal(documentName(uri), '1000'); // an opaque id until the name is known
  rememberDocumentName(uri, 'Level 2\u0000 / plan.pdf');
  assert.equal(documentName(uri), 'Level 2 _ plan.pdf');
});

test('a content URI that carries its file name shows it until the name is known', () => {
  assert.equal(documentName('content://com.android.externalstorage.documents/document/primary%3ADownload%2Fplan.pdf'), 'plan.pdf');
  rememberDocumentName('/not/a/uri.pdf', 'x.pdf');
  assert.equal(documentName('/not/a/uri.pdf'), 'uri.pdf');
});

test('a new document gets the media type of its name', async () => {
  const { mimeTypeFor } = await import('./document-name.js');
  assert.equal(mimeTypeFor('plan-markups.csv'), 'text/csv');
  assert.equal(mimeTypeFor('plan_page0001.PNG'), 'image/png');
  assert.equal(mimeTypeFor('plan.pdf'), 'application/pdf');
  assert.equal(mimeTypeFor('plan-markups.xlsx'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.equal(mimeTypeFor('no-extension'), 'application/octet-stream');
});

test('an export is named after its drawing and its label', () => {
  assert.equal(exportFileName({ fileName: 'Level 2 plan.pdf' }, 'Takeoff', 'csv'), 'Level 2 plan-takeoff.csv');
  assert.equal(exportFileName({ fileName: 'mep.pdf' }, 'Piping schedule', 'csv'), 'mep-piping-schedule.csv');
  assert.equal(exportFileName(null, 'Duct schedule', 'csv'), 'drawing-duct-schedule.csv');
  assert.equal(mimeOf(exportFileName({ fileName: 'a.pdf' }, 'Takeoff', 'csv')), 'text/csv');
});
