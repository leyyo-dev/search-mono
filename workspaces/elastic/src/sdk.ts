/**
 * The Elasticsearch client the engine uses, for applications that need it:
 * `import { elasticsearch } from '@leyyo/search-elastic/sdk'`. Kept out of the main entry, so
 * importing the driver loads no library; the driver loads it when the engine opens.
 */
export * as elasticsearch from '@elastic/elasticsearch';
