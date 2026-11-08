import './guard.ts';

export {
  SEARCH_ELASTIC_CONFIG,
  SearchElasticConfig,
  type SearchElasticOptions,
} from './config/elastic.config.ts';
export { SearchElastic, SearchElasticSetup, type SearchElasticNative } from './elastic.ts';
// The only Elasticsearch client of the process; applications import it from here.
export * as elasticsearch from '@elastic/elasticsearch';
