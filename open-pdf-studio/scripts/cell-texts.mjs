// What the Markups List shows in its cells, for browser smokes. A cell that
// can be edited in the list holds a text field or a menu: its own text is
// empty (or every choice at once), so the control's value is what it shows.
import assert from 'node:assert/strict';

export function cellTexts(page, selector) {
  return page.locator(selector).evaluateAll((cells) => cells.map((cell) => {
    const control = cell.querySelector('input, select');
    if (!control) return cell.textContent.trim();
    if (control.type === 'checkbox') return String(control.checked);
    return control.value.trim();
  }));
}

/** Waits until the cells show exactly these texts, in this order. */
export async function waitForCellTexts(page, selector, expected, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  let shown = await cellTexts(page, selector);
  while (shown.join('\n') !== expected.join('\n') && Date.now() < deadline) {
    await page.waitForTimeout(100);
    shown = await cellTexts(page, selector);
  }
  assert.deepEqual(shown, expected, `cells ${selector}`);
}
