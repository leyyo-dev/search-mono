import './guard.ts';

export {
  TypesenseSearchEngine,
  TypesenseSearchSetup,
  type TypesenseSearchSetupOptions,
} from './typesense.ts';
// The only Typesense client of the process; applications import it from here.
export * as typesense from 'typesense';
