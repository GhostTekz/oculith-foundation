// Ids of the starting count categories. A count markup stores the id of its
// category in the file (/OPS_CountCategory, XFDF opscountcategory). The
// three starting categories used to have Dutch ids; they now have English
// ones. A count read with an old id belongs to the same category:
//
//   deuren        -> doors
//   ramen         -> windows
//   stopcontacten -> receptacles
//
// In memory every count carries the current id, so numbering, tallies and
// schedules see one category. The file keeps the spelling it was read with
// (`categoryIdAsRead`): a save does not rewrite the id of a count that
// already exists, and a build from before this change still reads such a
// count into its own category. Only a newly placed count gets the new id.
// Pure: no state, no DOM.

export const LEGACY_COUNT_CATEGORY_IDS = Object.freeze({
  deuren: 'doors',
  ramen: 'windows',
  stopcontacten: 'receptacles',
});

/** The current id for an id as stored; any other id is returned as it is. */
export function countCategoryId(stored) {
  return typeof stored === 'string' && Object.hasOwn(LEGACY_COUNT_CATEGORY_IDS, stored)
    ? LEGACY_COUNT_CATEGORY_IDS[stored] : stored;
}

/**
 * Give a count the current category id and remember the spelling it came
 * with. Changes `annotation` in place; other markups are left alone.
 */
export function adoptCountCategoryId(annotation) {
  if (annotation?.type !== 'count') return annotation;
  const current = countCategoryId(annotation.categoryId);
  if (current !== annotation.categoryId) {
    annotation.categoryIdAsRead = annotation.categoryId;
    annotation.categoryId = current;
  }
  return annotation;
}

/**
 * The id to write for a count: the spelling it was read with while it is
 * still in that category, else its current id ('' when it has none).
 */
export function storedCountCategoryId(annotation) {
  const id = typeof annotation?.categoryId === 'string' ? annotation.categoryId : '';
  const asRead = annotation?.categoryIdAsRead;
  return typeof asRead === 'string' && id && countCategoryId(asRead) === id ? asRead : id;
}
