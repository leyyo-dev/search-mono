/**
 * Fuse.js, the library the engine uses, for applications that need it:
 * `import { Fuse } from '@leyyo/search-fuse/sdk'`. Kept out of the main entry, so importing the
 * driver loads no library; the driver loads it when the engine opens.
 */
export { default as Fuse } from 'fuse.js';
