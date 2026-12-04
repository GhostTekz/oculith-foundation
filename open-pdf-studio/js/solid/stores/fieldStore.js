// Field panels that float over the sheet (components/field/FieldOverlays.jsx):
// the count tally. Open state only; each panel reads its own data.
import { createSignal } from 'solid-js';

const [tallyOpen, setTallyOpen] = createSignal(false);
export { tallyOpen, setTallyOpen };
export const toggleTally = () => setTallyOpen(!tallyOpen());
