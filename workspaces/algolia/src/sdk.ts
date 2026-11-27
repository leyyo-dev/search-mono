/**
 * The Algolia client the engine uses, for applications that need it:
 * `import { algolia } from '@leyyo/search-algolia/sdk'`. Kept out of the main entry, so importing
 * the driver loads no library; the driver loads it when the engine opens.
 */
export * as algolia from 'algoliasearch';
