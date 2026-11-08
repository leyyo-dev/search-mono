// samet-define:literal
const ITEMS = ['memory', 'performance', 'match', 'score', 'default'] as const;
/** A preset of FlexSearch: how it weighs memory, speed and the quality of matches. */
export type FlexPreset = (typeof ITEMS)[number];
/** Every value of `FlexPreset`. */
export const FlexPresetItems: readonly [FlexPreset, ...FlexPreset[]] = ITEMS;
