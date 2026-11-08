import './guard.ts';

export {
  SEARCH_TYPESENSE_CONFIG,
  SearchTypesenseConfig,
  type SearchTypesenseOptions,
} from './config/typesense.config.ts';
export { SearchTypesense, SearchTypesenseSetup, type SearchTypesenseNative } from './typesense.ts';
// The only Typesense client of the process; applications import it from here.
export * as typesense from 'typesense';
