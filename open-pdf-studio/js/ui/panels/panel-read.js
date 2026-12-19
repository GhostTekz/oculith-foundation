// One reader per panel. A later refresh supersedes an older one, including
// A -> B -> A and a reload that keeps the same document object.
export function createPanelReader(active) {
  let generation = 0;
  return (doc) => {
    const ticket = ++generation;
    const pdf = doc?.pdfDoc;
    return () => ticket === generation && active() === doc && doc?.pdfDoc === pdf;
  };
}
