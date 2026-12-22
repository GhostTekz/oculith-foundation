import { createSignal } from 'solid-js';
import { parsePageRange } from '../../../annotations/page-range.js';
import { formatPageRangeString } from '../../stores/panels/thumbnailStore.js';

// Capture the original PDF before any lazy imports or menu cleanup. A
// thumbnail outside the selection is a request for just that sheet.
export function extractDialogData(source, target = source?.currentPage, selection = []) {
  const pdfDoc = source?.pdfDoc;
  const pages = selection.includes(target) ? selection : [target];
  return {
    source, pdfDoc, sourcePath: source?.filePath,
    totalPages: pdfDoc?.numPages, currentPage: source?.currentPage,
    pageRange: target == null ? '' : formatPageRangeString(pages),
  };
}

function extractSelection(data, range, active, pagesAndMarkupsOnly) {
  const { source, pdfDoc, totalPages } = data;
  if (!pdfDoc || source !== active || source?.pdfDoc !== pdfDoc || source.filePath !== data.sourcePath ||
      !Number.isSafeInteger(totalPages) || totalPages < 1 || pdfDoc.numPages !== totalPages) {
    return { error: 'changed' };
  }
  const parsed = parsePageRange(range, totalPages);
  if (parsed.error) return parsed;
  const readOnly = source.readOnly || (source.pdfaCompliance && !source.pdfADismissed);
  return { pages: parsed.pages, canDelete: !pagesAndMarkupsOnly && !readOnly && parsed.pages.length < totalPages };
}

// The save picker may cancel, fail, or outlive the dialog. Only a confirmed
// save lets the caller close the original dialog.
export function createExtractForm(data, getActive, extract) {
  const [pageRange, setPageRange] = createSignal(data.pageRange);
  const [pagesAndMarkupsOnly, setPagesAndMarkupsOnly] = createSignal(false);
  const [deleteAfter, setDeleteAfter] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal(null);
  const selection = () => extractSelection(data, pageRange(), getActive(), pagesAndMarkupsOnly());

  function changeCopyMode(checked) {
    if (busy()) return;
    // Neither choosing the copy nor going back can authorize removal.
    setDeleteAfter(false);
    setError(null);
    setPagesAndMarkupsOnly(checked);
  }

  function changeRange(text) {
    // Consent to remove one set of pages never extends to a new set.
    setDeleteAfter(false);
    setError(null);
    setPageRange(text);
  }

  async function save() {
    if (busy()) return false;
    // Recheck identity on submit, even when nothing in the field changed.
    const request = selection();
    if (request.error) {
      setError({ code: request.error });
      return false;
    }
    setBusy(true);
    setError(null);
    try {
      const saved = pagesAndMarkupsOnly()
        ? await extract(request.pages, false, data.source, { pagesAndMarkupsOnly: true })
        : await extract(request.pages, request.canDelete && deleteAfter(), data.source);
      return saved === true;
    } catch (err) {
      // A failure can come after writing the copy, during removal.
      // A retry should never implicitly repeat that destructive step.
      setDeleteAfter(false);
      // An add-on's refusal can be avoided for a copy. A write failure
      // or a page-count mismatch cannot be fixed by leaving out records.
      const message = err?.message;
      const suggestCopy = !pagesAndMarkupsOnly() &&
        /^Cannot extract pages\b.*(?:cannot be read|PDF data)/i.test(message);
      setError({ code: 'save', message, suggestCopy });
      return false;
    } finally {
      setBusy(false);
    }
  }

  return { pageRange, changeRange, pagesAndMarkupsOnly, changeCopyMode,
    deleteAfter, setDeleteAfter, busy, error, selection, save };
}
