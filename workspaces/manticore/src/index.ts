import './guard.ts';

export {
  SEARCH_MANTICORE_CONFIG,
  SearchManticoreConfig,
  type SearchManticoreOptions,
} from './config/manticore.config.ts';
export {
  SearchManticore,
  SearchManticoreSetup,
  type ManticoreClient,
  type SearchManticoreNative,
} from './manticore.ts';
// The only Manticore client of the process; applications import it from here.
export {
  manticoresearch,
  type ManticoreApiClient,
  type ManticoreIndexApi,
  type ManticoreLibrary,
  type ManticoreSearchApi,
  type ManticoreSqlResponse,
  type ManticoreUtilsApi,
} from './library.ts';
