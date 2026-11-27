/**
 * MiniSearch, the library the engine uses, for applications that need it:
 * `import { MiniSearch } from '@leyyo/search-minisearch/sdk'`. Kept out of the main entry, so
 * importing the driver loads no library; the driver loads it when the engine opens.
 */
export { default as MiniSearch } from 'minisearch';
