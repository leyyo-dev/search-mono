import './guard.ts';

export {
  AlgoliaSearchEngine,
  AlgoliaSearchSetup,
  type AlgoliaSearchClientOptions,
  type AlgoliaSearchSetupOptions,
} from './algolia.ts';
// The only Algolia client of the process; applications import it from here.
export * as algolia from 'algoliasearch';
