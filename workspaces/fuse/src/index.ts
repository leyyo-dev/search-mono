import './guard.ts';

export {
  SEARCH_FUSE_CONFIG,
  SearchFuseConfig,
  type SearchFuseOptions,
} from './config/fuse.config.ts';
export {
  SearchFuse,
  SearchFuseSetup,
  type FuseSearchData,
  type FuseSearchIndex,
  type SearchFuseNative,
} from './fuse.ts';
// The only Fuse.js of the process; applications import it from here.
export { default as Fuse } from 'fuse.js';
