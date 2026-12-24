// One cell of a CSV file. Labels, tags and contents come from the opened
// drawing, so a text a spreadsheet would run as a formula (= + - @ first)
// is written with a ' before it and shows as text. A plain number, also a
// negative one, stays a number.
const FORMULA_START = /^[\s\u0000-\u001f]*[=+\-@]/u;
const PLAIN_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u;

/** The text of one cell, safe to open in a spreadsheet and quoted where needed. */
export function csvCell(value) {
  let text = String(value ?? '');
  if (FORMULA_START.test(text) && !PLAIN_NUMBER.test(text)) text = `'${text}`;
  return /[",\n\r]/u.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
