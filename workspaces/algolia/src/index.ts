import './guard.ts';

export {
  SEARCH_ALGOLIA_CONFIG,
  SearchAlgoliaConfig,
  type SearchAlgoliaOptions,
} from './config/algolia.config.ts';
export { SearchAlgolia, SearchAlgoliaSetup, type SearchAlgoliaNative } from './algolia.ts';
// The only Algolia client of the process; applications import it from here.
export * as algolia from 'algoliasearch';
