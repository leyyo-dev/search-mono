import './guard.ts';

export { OpenSearchEngine, OpenSearchSetup, type OpenSearchSetupOptions } from './open.ts';
// The only OpenSearch client of the process; applications import it from here.
export * as opensearch from '@opensearch-project/opensearch';
