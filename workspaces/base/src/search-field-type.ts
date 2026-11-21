// leyyo-define:literal
const ITEMS = ['text', 'keyword', 'number', 'boolean', 'date'] as const;
/**
 * The type of an index field: `text` is searched by the query of a search; `keyword`, `number`,
 * `boolean` and `date` (an ISO 8601 time) are filtered and sorted.
 * @see ISO 8601
 */
export type SearchFieldType = (typeof ITEMS)[number];
/** Every value of `SearchFieldType`. */
export const SearchFieldTypeItems: readonly [SearchFieldType, ...SearchFieldType[]] = ITEMS;
