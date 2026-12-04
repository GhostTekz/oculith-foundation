// A question with a few answers as buttons (components/field/ChoiceDialog.jsx).
// Resolves to the chosen id, or null when the dialog is closed.
export async function askChoice({ title = '', message = '', choices = [] }) {
  const { openDialog } = await import('../solid/stores/dialogStore.js');
  return new Promise((resolve) => openDialog('choice', { title, message, choices, resolve }));
}
