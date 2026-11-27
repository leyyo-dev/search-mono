/**
 * The Meilisearch client the engine uses, for applications that need it:
 * `import { meilisearch } from '@leyyo/search-meili/sdk'`. Kept out of the main entry, so
 * importing the driver loads no library; the driver loads it when the engine opens.
 */
export * as meilisearch from 'meilisearch';
