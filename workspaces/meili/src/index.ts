import './guard.ts';

export { MeiliSearchEngine, MeiliSearchSetup, type MeiliSearchSetupOptions } from './meili.ts';
// The only Meilisearch client of the process; applications import it from here.
export * as meilisearch from 'meilisearch';
