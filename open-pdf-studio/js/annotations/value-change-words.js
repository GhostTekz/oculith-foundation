// The words for a value recalculated on open (value-change.js): on the
// document's bar, in the message shown once when the file is read, beside
// the markup on the drawing and in the schedule. One place, so they agree
// and node can check them. `t` is i18next's t (keys in the common namespace).

function oneReason(t, reason) {
  if (reason === 'self-crossing') {
    return t('valueChange.reason.selfCrossing', {
      defaultValue: 'The outline crosses itself, and part of it was left out.',
    });
  }
  if (reason === 'nested-island') {
    return t('valueChange.reason.nestedIsland', {
      defaultValue: 'An island inside a cut-out was left out.',
    });
  }
  if (reason === 'ring-roles') {
    return t('valueChange.reason.ringRoles', {
      defaultValue: 'A part and a cut-out were mixed up.',
    });
  }
  if (reason === 'curve-stale') {
    return t('valueChange.reason.curveStale', {
      defaultValue: 'The stored value was not the area of the outline in the file.',
    });
  }
  if (reason === 'polygon-bounding-box') return polygonBoxLine(t);
  return t('valueChange.reason.overlapUnion', {
    defaultValue: 'Overlapping parts were counted twice.',
  });
}

/** Why the value changed: a sentence for each cause the record names. */
export function valueChangeReason(t, reason) {
  return String(reason || '').split('+').map((part) => oneReason(t, part)).join(' ');
}

/** The one line for a document whose regular polygons were scheduled as their boxes. */
export function polygonBoxLine(t) {
  return t('valueChange.polygonBox', {
    defaultValue: 'Regular polygon areas are now the polygon, not its bounding box.',
  });
}

/** When an outline could not be measured exactly: its label carries the mark. */
export function approximateArea(t) {
  return t('valueChange.approximate', {
    defaultValue: 'This outline could not be measured exactly. Its area is marked \u2248 and may count overlapping parts twice. Simplify the outline for an exact area.',
  });
}

/** When an outline has a point that is not on the page. */
export function invalidOutline(t) {
  return t('valueChange.invalid', {
    defaultValue: 'This outline has a point that is not on the page, so it has no area. Redraw it.',
  });
}

/** In the Markups List, on a row whose value was recalculated. */
export function valueChangeRowLabel(t) {
  return t('valueChange.row', { defaultValue: 'Value recalculated, not acknowledged' });
}

/** Beside the markup: the value it had. */
export function valueChangeNote(t, record) {
  return t('valueChange.note', {
    value: record?.text || `${record?.from ?? ''} ${record?.unit ?? ''}`.trim(),
    defaultValue: 'Value changed from {{value}}',
  });
}

/** The document's summary. */
export function valueChangeSummary(t, count) {
  return t('valueChange.summary', {
    count,
    defaultValue_one: '{{count}} area was recalculated. It shows the value it had until you acknowledge it. Save to keep the new value.',
    defaultValue_other: '{{count}} areas were recalculated. Each shows the value it had until you acknowledge it. Save to keep the new values.',
  });
}

/** While stepping through: which one, what it read, what it reads now, and why. */
export function valueChangeStep(t, { index, count, from, to, reason }) {
  return t('valueChange.step', {
    index,
    count,
    from,
    to,
    reason: valueChangeReason(t, reason),
    defaultValue: '{{index}} of {{count}}: {{from}} is now {{to}}. {{reason}}',
  });
}

/** In a schedule whose totals include recalculated areas. */
export function valueChangeTotalsNote(t, count) {
  return t('valueChange.totals', {
    count,
    defaultValue_one: 'Totals include {{count}} recalculated area that has not been acknowledged.',
    defaultValue_other: 'Totals include {{count}} recalculated areas that have not been acknowledged.',
  });
}

/** In the drawing tool's message when a new outline crosses itself. */
export function selfCrossingDrawn(t) {
  return t('valueChange.drawnSelfCrossing', {
    defaultValue: 'This outline crosses itself. The area counts every part it encloses.',
  });
}

export function valueChangeActions(t) {
  return {
    review: t('valueChange.review', { defaultValue: 'Review' }),
    next: t('valueChange.next', { defaultValue: 'Next' }),
    previous: t('valueChange.previous', { defaultValue: 'Previous' }),
    acknowledge: t('valueChange.acknowledge', { defaultValue: 'Acknowledge' }),
    acknowledgeAll: t('valueChange.acknowledgeAll', { defaultValue: 'Acknowledge all' }),
  };
}

/**
 * A `t` for code with no component around it (the canvas): i18next's when it
 * is running, else the English default with its values filled in.
 */
export function plainT(i18next) {
  if (i18next?.isInitialized && typeof i18next.getFixedT === 'function') return i18next.getFixedT(null, 'common');
  return (_key, options = {}) => {
    const plural = Number(options.count) === 1 ? options.defaultValue_one : options.defaultValue_other;
    const text = String(plural ?? options.defaultValue ?? '');
    return text.replace(/\{\{(\w+)\}\}/gu, (_m, name) => String(options[name] ?? ''));
  };
}
