// samet-define:literal
const ITEMS = [
  'eq',
  'not-eq',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'in',
  'not-in',
  'includes',
  'intersects',
  'not-intersects',
  'null',
  'not-null',
  'starts',
  'contains',
  'matches',
] as const;
/**
 * The operator of a filter condition, the names of the leyyo list filters. On a single value:
 * `eq` to `lte` take one value, `between` two (both ends included), `in` and `not-in` one or more.
 * On an array field: `includes` (all of the values), `intersects` (at least one of them) and
 * `not-intersects` (none of them), each taking one or more. On a keyword field, one text value,
 * case-sensitive: `starts` (begins with it), `contains` (has it inside) and `matches` (a pattern
 * of `*` for any text and `?` for one character). On any field, no value: `null` (the document
 * has no value: a document never keeps `null`, so missing and `null` are one) and `not-null`.
 */
export type SearchFilterOp = (typeof ITEMS)[number];
/** Every value of `SearchFilterOp`. */
export const SearchFilterOpItems: readonly [SearchFilterOp, ...SearchFilterOp[]] = ITEMS;
