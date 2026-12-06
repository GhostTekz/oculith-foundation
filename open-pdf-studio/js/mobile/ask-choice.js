// A question with a few answers as buttons (components/field/ChoiceDialog.jsx).
// Resolves to the chosen id, or null when the dialog is closed.
//
// One question at a time: the dialog host shows one dialog of a name, so a
// second question asked while one is open (two exports asked for at once)
// waits for the first answer instead of being dropped with its promise left
// unanswered.
let queue = Promise.resolve();

export function askChoice({ title = '', message = '', choices = [] } = {}) {
  const asked = queue.then(async () => {
    const { openDialog } = await import('../solid/stores/dialogStore.js');
    return new Promise((resolve) => openDialog('choice', { title, message, choices, resolve }));
  });
  queue = asked.then(() => undefined, () => undefined);
  return asked;
}
