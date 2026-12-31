// The colours of styles/ox-tokens.css as the page resolves them in its present
// theme, for smokes that check a part of the screen uses the right token:
//   const token = await tokenColours(page, ['chrome', 'text-3']);
//   assert.equal(styles.chrome, token.chrome);
export function tokenColours(page, names) {
  return page.evaluate((list) => {
    const probe = document.body.appendChild(document.createElement('i'));
    const colours = {};
    for (const name of list) {
      if (!getComputedStyle(probe).getPropertyValue(`--ox-${name}`)) throw new Error(`No design token --ox-${name}`);
      probe.style.color = `var(--ox-${name})`;
      colours[name] = getComputedStyle(probe).color;
    }
    probe.remove();
    return colours;
  }, names);
}
