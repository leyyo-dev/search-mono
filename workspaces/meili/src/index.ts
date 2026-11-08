import './guard.ts';

export {
  SEARCH_MEILI_CONFIG,
  SearchMeiliConfig,
  type SearchMeiliOptions,
} from './config/meili.config.ts';
export { SearchMeili, SearchMeiliSetup, type SearchMeiliNative } from './meili.ts';
// The only Meilisearch client of the process; applications import it from here.
export * as meilisearch from 'meilisearch';
