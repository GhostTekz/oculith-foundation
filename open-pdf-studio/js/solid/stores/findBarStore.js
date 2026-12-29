import { createSignal } from 'solid-js';

const [visible, setVisible] = createSignal(false);
// Counts requests to put the keyboard in the search field (Ctrl+F), also
// while the bar is already open.
const [focusRequest, setFocusRequest] = createSignal(0);
const [resultsText, setResultsText] = createSignal('');
const [messageText, setMessageText] = createSignal('');
const [notFound, setNotFound] = createSignal(false);
const [navDisabled, setNavDisabled] = createSignal(true);
const [searching, setSearching] = createSignal(false);
const [replaceMode, setReplaceMode] = createSignal(false);
const [replaceText, setReplaceText] = createSignal('');
// Zoekbronnen: de PDF-tekst en de tekst in annotaties (beide standaard aan).
const [searchInText, setSearchInText] = createSignal(true);
const [searchInAnnotations, setSearchInAnnotations] = createSignal(true);
// Resultatenlijst onder de zoekbalk: treffers per pagina + de pagina van de
// huidige treffer (voor het markeren van de actieve regel).
const [resultGroups, setResultGroups] = createSignal([]);
const [resultsOpen, setResultsOpen] = createSignal(true);
const [currentResultPage, setCurrentResultPage] = createSignal(0);
// Beide bronnen uit: geen resultaten, maar ook geen foutmelding.
const [sourcesOff, setSourcesOff] = createSignal(false);

// How far a search is: { searched, total, markups: { read, total } | null,
// unread: [{ page, reason }], done }, or null without one.
const [progress, setProgress] = createSignal(null);
// The hit the arrows and the list stand on.
const [currentResult, setCurrentResult] = createSignal(null, { equals: false });
// Size of the results in the find bar ({ width, height } in CSS px), as the
// user last dragged it; null: the size the style sheet gives.
const [listSize, setListSize] = createSignal(null);

export {
  visible, setVisible,
  focusRequest, setFocusRequest,
  resultsText, setResultsText,
  messageText, setMessageText,
  notFound, setNotFound,
  navDisabled, setNavDisabled,
  searching, setSearching,
  replaceMode, setReplaceMode,
  replaceText, setReplaceText,
  searchInText, setSearchInText,
  searchInAnnotations, setSearchInAnnotations,
  resultGroups, setResultGroups,
  resultsOpen, setResultsOpen,
  currentResultPage, setCurrentResultPage,
  sourcesOff, setSourcesOff,
  progress, setProgress,
  currentResult, setCurrentResult,
  listSize, setListSize,
};
