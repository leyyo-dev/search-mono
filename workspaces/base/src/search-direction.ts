// samet-define:literal
const ITEMS = ['asc', 'desc'] as const;
/** The direction of a sort. */
export type SearchDirection = (typeof ITEMS)[number];
/** Every value of `SearchDirection`. */
export const SearchDirectionItems: readonly [SearchDirection, ...SearchDirection[]] = ITEMS;
