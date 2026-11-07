import './guard.ts';

export {
  FuseSearchEngine,
  FuseSearchSetup,
  type FuseSearchData,
  type FuseSearchIndex,
  type FuseSearchIndexOptions,
  type FuseSearchSetupOptions,
} from './fuse.ts';
// The only Fuse.js of the process; applications import it from here.
export { default as Fuse } from 'fuse.js';
