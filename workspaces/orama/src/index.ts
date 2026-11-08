import './guard.ts';

export {
  SEARCH_ORAMA_CONFIG,
  SearchOramaConfig,
  type SearchOramaOptions,
} from './config/orama.config.ts';
export {
  SearchOrama,
  SearchOramaSetup,
  type OramaSearchData,
  type OramaSearchIndex,
  type SearchOramaNative,
} from './orama.ts';
// The only Orama of the process; applications import it from here.
export * as orama from '@orama/orama';
