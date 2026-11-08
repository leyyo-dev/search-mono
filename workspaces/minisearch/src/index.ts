import './guard.ts';

export {
  SEARCH_MINISEARCH_CONFIG,
  SearchMinisearchConfig,
  type SearchMinisearchOptions,
} from './config/minisearch.config.ts';
export {
  SearchMinisearch,
  SearchMinisearchSetup,
  type MiniSearchData,
  type MiniSearchIndex,
  type SearchMinisearchNative,
} from './minisearch.ts';
// The only MiniSearch of the process; applications import it from here.
export { default as MiniSearch } from 'minisearch';
