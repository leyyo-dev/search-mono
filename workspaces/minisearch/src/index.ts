import './guard.ts';

export {
  MiniSearchEngine,
  MiniSearchSetup,
  type MiniSearchData,
  type MiniSearchIndex,
  type MiniSearchIndexOptions,
  type MiniSearchSetupOptions,
} from './minisearch.ts';
// The only MiniSearch of the process; applications import it from here.
export { default as MiniSearch } from 'minisearch';
