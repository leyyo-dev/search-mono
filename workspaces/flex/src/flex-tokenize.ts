// samet-define:literal
const ITEMS = [
  'strict',
  'exact',
  'default',
  'tolerant',
  'forward',
  'reverse',
  'bidirectional',
  'full',
] as const;
/** How FlexSearch cuts a word into the parts it matches: whole, its start, its end, any part. */
export type FlexTokenize = (typeof ITEMS)[number];
/** Every value of `FlexTokenize`. */
export const FlexTokenizeItems: readonly [FlexTokenize, ...FlexTokenize[]] = ITEMS;
