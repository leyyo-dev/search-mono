/**
 * The OpenSearch client the engine uses, for applications that need it:
 * `import { opensearch } from '@leyyo/search-open/sdk'`. Kept out of the main entry, so importing
 * the driver loads no library; the driver loads it when the engine opens.
 */
export * as opensearch from '@opensearch-project/opensearch';
