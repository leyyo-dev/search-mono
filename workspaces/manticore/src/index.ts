import './guard.ts';

export {
  ManticoreSearchEngine,
  ManticoreSearchSetup,
  type ManticoreClient,
  type ManticoreOptions,
  type ManticoreSearchSetupOptions,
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
