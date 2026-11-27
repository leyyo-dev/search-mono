import { manticoreLoader, type ManticoreLibrary } from './library.ts';

/**
 * The official client of Manticore Search the engine uses, for applications that need it:
 * `import { manticoresearch } from '@leyyo/search-manticore/sdk'`. Kept out of the main entry, so
 * importing the driver loads no library; the driver loads it when the engine opens.
 */
export const manticoresearch: ManticoreLibrary = manticoreLoader.load();
