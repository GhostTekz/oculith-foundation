// Reading a PDF that holds the words pdf-lib writes for a number that is not
// finite: `Infinity`, `-Infinity`, `NaN`. They are no PDF token. pdf-lib's
// parser stops at one, and in an object stream it then loses every object
// after it (other markups, sometimes pages). Other readers skip or null the
// value. This reads each of them as null, which a dictionary treats as an
// absent entry (ISO 32000-1, 7.3.7), so the rest of the file reads and the
// next save writes valid PDF.
//
// Imported for its effect, once per JavaScript context that parses with
// pdf-lib (the page and the pdf-lib worker).

import { PDFNull, PDFObjectParser } from 'pdf-lib';

const WORDS = ['-Infinity', 'Infinity', 'NaN'].map((w) => Uint8Array.from(w, (c) => c.charCodeAt(0)));
// PDF white-space and delimiters (ISO 32000-1, 7.2.2): where a word ends.
const END = new Set([0, 9, 10, 12, 13, 32, 0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);
const MARK = Symbol.for('ocudraw.pdfLibNonFinite');

function matchWord(parser, word) {
  const start = parser.bytes.offset();
  if (!parser.matchKeyword(word)) return false;
  if (parser.bytes.done() || END.has(parser.bytes.peek())) return true;
  parser.bytes.moveTo(start);
  return false;
}

const proto = PDFObjectParser.prototype;
if (!proto[MARK]) {
  const parseObject = proto.parseObject;
  proto.parseObject = function parseObjectNonFinite() {
    this.skipWhitespaceAndComments();
    const first = this.bytes.peek();
    // '-', 'I', 'N': only then can one of the words start here.
    if (first === 0x2d || first === 0x49 || first === 0x4e) {
      for (const word of WORDS) if (matchWord(this, word)) return PDFNull;
    }
    return parseObject.call(this);
  };
  proto[MARK] = true;
}
