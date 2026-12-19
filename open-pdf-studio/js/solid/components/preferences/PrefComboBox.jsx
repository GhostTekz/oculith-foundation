import { Portal } from 'solid-js/web';
import useDropdown from './useDropdown.js';
import { shownAfterCommit, readComboText, comboCommit } from './combo-shown.js';
import { useTranslation } from '../../../i18n/useTranslation.js';

export default function PrefComboBox(props) {
  const { t } = useTranslation('common');
  const options = props.options || [100, 80, 60, 40, 20];
  const min = props.min ?? 0;
  const max = props.max ?? 100;
  const suffix = props.suffix !== undefined ? props.suffix : '%';

  const { open, setOpen, dropdownStyle, setWrapperRef, setDropdownRef, toggleDropdown } =
    useDropdown(options.length);

  const isDisabled = () => typeof props.disabled === 'function' ? props.disabled() : !!props.disabled;

  // What the field shows for the stored value, to go back to.
  const shownText = () => (props.value() === 'mixed' ? 'Mixed' : String(props.value() ?? ''));
  // The field marked, with the reason as its tooltip; `why` null clears it.
  const mark = (el, why) => {
    if (why) {
      el.setAttribute('aria-invalid', 'true');
      el.title = t(`numberField.${why}`, { min, max });
    } else if (el.hasAttribute('aria-invalid')) {
      el.removeAttribute('aria-invalid');
      el.removeAttribute('title');
    }
  };
  // The owner of the value may refuse it too (a number its property cannot hold).
  const give = (el, val) => {
    if (props.setValue(val) === false) { mark(el, 'refused'); return false; }
    return true;
  };

  // While typing, a value is given as soon as it is one the field allows.
  // Nothing is clamped or rewritten under the fingers: the 1 of 10 in a field
  // that starts at 6 waits for its 0. Text that is no number (1/2, 12abc) is
  // marked and never read in part.
  function handleInput(e) {
    if (isDisabled()) return;
    const read = readComboText(e.target.value, { min, max });
    mark(e.target, read.kind === 'invalid' ? 'notANumber' : null);
    if (read.kind === 'value' && read.inRange) give(e.target, read.value);
  }

  // With `showStored` the field shows the value as stored after Enter or
  // leaving it (combo-shown.js).
  const shownAfter = (val) => shownAfterCommit(val, props.value?.(), props.showStored);

  // Leaving the field or Enter (combo-shown.js comboCommit). The text as the
  // field showed it, or an empty field, stores nothing: a stored value is
  // never moved into the field's range by passing through it, and "Mixed"
  // leaves several markups their own values. A typed number outside the
  // range, or text that is no number, is refused and stays marked with the
  // range; nothing is clamped.
  function commit(el) {
    const done = comboCommit(el.value, shownText(), { min, max });
    if (done.kind === 'same') { mark(el, null); el.value = shownText(); return true; }
    if (done.kind !== 'store') { mark(el, done.kind === 'range' ? 'outOfRange' : 'notANumber'); return false; }
    mark(el, null);
    const val = done.value;
    if (!give(el, val)) return false;
    el.value = shownAfter(val);
    return true;
  }

  function handleBlur(e) {
    if (isDisabled()) return;
    commit(e.target);
  }

  function handleKeyDown(e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!commit(e.target)) return; // refused: stay in the field to correct it
      setOpen(false);
      e.target.blur();
    }
  }

  // Back in a field that was left marked: the stored value again, to start over.
  function handleFocus(e) {
    if (e.target.hasAttribute('aria-invalid')) { mark(e.target, null); e.target.value = shownText(); }
    if (props.value() === 'mixed') e.target.value = '';
  }

  function selectOption(val) {
    if (isDisabled()) return;
    props.setValue(val);
    setOpen(false);
  }

  return (
    <div class="pref-combo" classList={{ disabled: isDisabled() }} ref={setWrapperRef}>
      <input
        type="text"
        class="pref-combo-input"
        value={props.value() === 'mixed' ? 'Mixed' : props.value()}
        placeholder={props.value() === 'mixed' ? 'Mixed' : undefined}
        disabled={isDisabled()}
        onInput={handleInput}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        onFocus={handleFocus}
      />
      <span class="pref-combo-suffix">{props.value() === 'mixed' ? '' : suffix}</span>
      <button type="button" class="pref-combo-arrow" tabIndex={-1} disabled={isDisabled()} onMouseDown={(e) => toggleDropdown(e, isDisabled())}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M6 9l6 6 6-6"/>
        </svg>
      </button>
      <Portal>
        <div class="pref-combo-dropdown" classList={{ show: open() }}
          style={dropdownStyle()} ref={setDropdownRef}>
          {options.map(opt => (
            <div
              class="pref-combo-option"
              classList={{ selected: props.value() === opt }}
              onMouseDown={() => selectOption(opt)}
            >
              {opt} {suffix}
            </div>
          ))}
        </div>
      </Portal>
    </div>
  );
}
