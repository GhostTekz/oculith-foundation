// Field panels over the sheet (not modal: the sheet stays tappable): the
// count tally, and later notices such as the scale-mismatch warning.
import { Show, lazy } from 'solid-js';
import { tallyOpen } from '../../stores/fieldStore.js';

const CountTallyPanel = lazy(() => import('./CountTallyPanel.jsx'));
import ScaleMismatchBanner from './ScaleMismatchBanner.jsx';
import LinkBackBar from './LinkBackBar.jsx';
import { tabletLayout } from '../../stores/tabletStore.js';

export default function FieldOverlays() {
  return (
    <>
      <ScaleMismatchBanner />
      <Show when={tabletLayout}><LinkBackBar /></Show>
      <Show when={tallyOpen()}><CountTallyPanel /></Show>
    </>
  );
}
