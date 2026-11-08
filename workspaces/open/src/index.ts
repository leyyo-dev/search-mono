import './guard.ts';

export {
  SEARCH_OPEN_CONFIG,
  SearchOpenConfig,
  type SearchOpenOptions,
} from './config/open.config.ts';
export { SearchOpen, SearchOpenSetup, type SearchOpenNative } from './open.ts';
// The only OpenSearch client of the process; applications import it from here.
export * as opensearch from '@opensearch-project/opensearch';
