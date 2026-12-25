import test from 'node:test';
import assert from 'node:assert/strict';
import { annotationToTopic, topicToAnnotation } from './bcf-mapping.js';
import { buildBcfZip } from './bcf-export.js';
import { parseBcfZip } from './bcf-import.js';

const box = (extra) => ({ id: 'a', type: 'box', page: 2, x: 1, y: 2, width: 3, height: 4, ...extra });
const back = async (annotation) => (await parseBcfZip(buildBcfZip([annotation], { projectName: 'p', snapshots: new Map() }), { pageCount: 3 })).annotations[0];

test('a markup keeps its own status through a BCF file', async () => {
  for (const status of ['accepted', 'rejected', 'cancelled', 'completed', 'reviewed', 'none', undefined]) {
    assert.equal((await back(box({ status }))).status, status);
  }
});

test('a markup without a subject does not get its text as one', async () => {
  const ann = await back(box({ text: 'Move this panel' }));
  assert.equal(ann.text, 'Move this panel');
  assert.ok(!ann.subject);
  assert.equal((await back(box({ subject: 'RFI', text: 'Move this panel' }))).subject, 'RFI');
});

test('a status or title another program changed is taken over', () => {
  const changed = (status, change) => topicToAnnotation({ ...annotationToTopic(box({ status, subject: 'Old' })), ...change }, 3);
  assert.equal(changed('none', { topicStatus: 'Closed' }).status, 'completed');
  assert.equal(changed('rejected', { topicStatus: 'Reopened' }).status, undefined);
  assert.equal(changed('rejected', { topicStatus: 'Waiting' }).status, 'rejected', 'a status we do not know changes nothing');
  assert.equal(changed('none', { title: 'New' }).subject, 'New');
});
