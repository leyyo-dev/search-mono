import './leyyo/guard.ts';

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
// The types of the Manticore client; the client itself is in the /sdk entry.
export type {
  ManticoreApiClient,
  ManticoreIndexApi,
  ManticoreLibrary,
  ManticoreSearchApi,
  ManticoreSqlResponse,
  ManticoreUtilsApi,
} from './library.ts';
