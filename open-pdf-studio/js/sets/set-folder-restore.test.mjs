// Set folders come back from Android's persisted tree grants when the
// page's own list was lost.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { mergeKnownFolders } = await import('./set-folder.js');

const T1 = 'content://com.android.externalstorage.documents/tree/primary%3AJobs';
const T2 = 'content://com.android.externalstorage.documents/tree/primary%3ADownload%2FSet';

test('a granted folder missing from the saved list is added back, once', () => {
  const { folders, added } = mergeKnownFolders([{ tree: T1, name: 'Jobs' }], [{ tree: T1, name: 'Jobs' }, { tree: T2, name: 'Set' }]);
  assert.deepEqual(folders.map((f) => f.tree), [T1, T2]);
  assert.deepEqual(added, [{ tree: T2, name: 'Set' }]);
});

test('nothing granted, or only what is saved: no change; not a content URI: ignored', () => {
  assert.equal(mergeKnownFolders([{ tree: T1, name: 'Jobs' }], []).added.length, 0);
  assert.equal(mergeKnownFolders([], [{ tree: '/sdcard/x' }, null]).folders.length, 0);
  assert.deepEqual(mergeKnownFolders(null, [{ tree: T2 }]).folders, [{ tree: T2, name: 'Folder' }]);
});
