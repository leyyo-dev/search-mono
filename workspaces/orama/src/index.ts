import './guard.ts';

export {
  OramaSearchEngine,
  OramaSearchSetup,
  type OramaSearchData,
  type OramaSearchIndex,
  type OramaSearchIndexOptions,
  type OramaSearchSetupOptions,
} from './orama.ts';
// The only Orama of the process; applications import it from here.
export * as orama from '@orama/orama';
