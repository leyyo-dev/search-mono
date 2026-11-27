/**
 * The Typesense client the engine uses, for applications that need it:
 * `import { typesense } from '@leyyo/search-typesense/sdk'`. Kept out of the main entry, so
 * importing the driver loads no library; the driver loads it when the engine opens.
 */
export * as typesense from 'typesense';
