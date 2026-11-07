import './guard.ts';

export {
  FlexSearchEngine,
  FlexSearchSetup,
  type FlexSearchData,
  type FlexSearchIndex,
  type FlexSearchIndexOptions,
  type FlexSearchSetupOptions,
} from './flex.ts';
// The only FlexSearch of the process; applications import it from here.
export { default as FlexSearch } from 'flexsearch';
