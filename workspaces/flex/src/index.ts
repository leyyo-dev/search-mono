import './guard.ts';
import './literals.ts';

export {
  SEARCH_FLEX_CONFIG,
  SearchFlexConfig,
  type SearchFlexOptions,
} from './config/flex.config.ts';
export { FlexPresetItems, type FlexPreset } from './flex-preset.ts';
export { FlexTokenizeItems, type FlexTokenize } from './flex-tokenize.ts';
export {
  SearchFlex,
  SearchFlexSetup,
  type FlexSearchData,
  type FlexSearchIndex,
  type SearchFlexNative,
} from './flex.ts';
// The only FlexSearch of the process; applications import it from here.
export { default as FlexSearch } from 'flexsearch';
