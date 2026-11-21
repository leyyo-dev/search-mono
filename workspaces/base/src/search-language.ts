// leyyo-define:literal
const ITEMS = ['en', 'tr', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'ru'] as const;
/** The language of a text field: how its words are stemmed and which stop words are skipped. */
export type SearchLanguage = (typeof ITEMS)[number];
/** Every value of `SearchLanguage`. */
export const SearchLanguageItems: readonly [SearchLanguage, ...SearchLanguage[]] = ITEMS;
