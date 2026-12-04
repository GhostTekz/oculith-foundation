// The symbol library (symbols/symbol-library.js): the electrical starter set
// and imported symbols, counted through their Tool Chest count tools.
import { registerCommand } from './registry.js';
import { lucide } from '../data/lucideIcons.js';
import { editable } from './util.js';
import { tallyOpen, toggleTally } from '../stores/fieldStore.js';

registerCommand({
  id: 'tools.symbols.library', label: 'common:symbolLibrary.commands.library', icon: lucide('layers'),
  category: 'tools.measure', enabled: editable,
  keywords: ['symbols', 'electrical', 'receptacle', 'switch', 'light', 'fixture', 'panel', 'fire alarm', 'count', 'starter'],
  run: () => import('../stores/dialogStore.js').then((m) => m.openDialog('symbol-library')),
});
registerCommand({
  id: 'tools.symbols.import', label: 'common:symbolLibrary.commands.import', icon: lucide('file-plus'),
  category: 'tools.measure', keywords: ['symbol', 'import', 'svg', 'png', 'pdf', 'custom'],
  run: async () => {
    const [{ importSymbolFiles }, { openDialog }] = await Promise.all([
      import('../../symbols/symbol-library.js'), import('../stores/dialogStore.js'),
    ]);
    const { added, problems } = await importSymbolFiles();
    if (problems.length) {
      const { showMessage } = await import('../../bridge.js');
      showMessage(problems.join('\n'));
    }
    if (added.length) openDialog('symbol-library');
    return added.length;
  },
});

// The count tally (components/field/CountTallyPanel.jsx).
registerCommand({
  id: 'tools.measure.tally', label: 'common:tally.command', icon: lucide('list-ordered'),
  category: 'tools.measure', keywords: ['count', 'tally', 'counter', 'takeoff', 'devices', 'glove'],
  checked: () => tallyOpen(),
  run: () => toggleTally(),
});
