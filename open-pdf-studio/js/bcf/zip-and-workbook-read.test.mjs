import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { unzip, zipStore } from './bcf-zip.js';
import { readXlsx } from '../pdf/xlsx-read.js';

/** A ZIP of one deflated entry: a stored one with its method and sizes set. */
function deflated(name, data) {
  const packed = deflateRawSync(data);
  const zip = zipStore([{ name, data: packed }]);
  const view = new DataView(zip.buffer);
  const central = view.getUint32(zip.length - 6, true);
  for (const at of [8, central + 10]) view.setUint16(at, 8, true);
  view.setUint32(22, data.length, true);
  view.setUint32(central + 24, data.length, true);
  return zip;
}

test('a compressed entry reads back', async () => {
  const files = await unzip(deflated('a.xml', Buffer.from('<a/>'.repeat(5000))));
  assert.equal(files.get('a.xml').length, 20000);
});

test('an archive that unpacks past the limit is refused before it is unpacked', async () => {
  const bomb = deflated('a.xml', Buffer.alloc(4 * 1024 * 1024));
  assert.ok(bomb.length < 10000);
  await assert.rejects(unzip(bomb, { maxEntryBytes: 1024 * 1024 }), /size limit/);
  await assert.rejects(unzip(bomb, { maxArchiveBytes: 1024 * 1024 }), /size limit/);
});

const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const book = (strings, cells) => zipStore([
  { name: '[Content_Types].xml', data: `<Types xmlns="${CT}"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/xml"/></Types>` },
  { name: '_rels/.rels', data: `<Relationships><Relationship Id="r1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
  { name: 'xl/workbook.xml', data: '<workbook xmlns:r="r"><sheets><sheet name="Prices" sheetId="1" r:id="r1"/></sheets></workbook>' },
  { name: 'xl/_rels/workbook.xml.rels', data: `<Relationships><Relationship Id="r1" Type="${REL}/worksheet" Target="s.xml"/><Relationship Id="r2" Type="${REL}/sharedStrings" Target="t.xml"/></Relationships>` },
  { name: 'xl/s.xml', data: `<worksheet><sheetData><row r="1">${cells}</row></sheetData></worksheet>` },
  { name: 'xl/t.xml', data: `<sst>${strings}</sst>` },
]);

test('an empty shared text does not move the texts after it to other cells', async () => {
  const { sheets } = await readXlsx(book('<si><t>EMT 3/4</t></si><si/><si><t>EMT 1</t></si>',
    '<c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="str"><v xml:space="preserve"> x</v></c>'));
  const cells = sheets[0].cells;
  assert.deepEqual(['A1', 'B1', 'C1', 'D1'].map((r) => cells.get(r).v), ['EMT 3/4', '', 'EMT 1', ' x']);
});
