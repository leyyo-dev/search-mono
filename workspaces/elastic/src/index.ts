import './guard.ts';

export {
  ElasticSearchEngine,
  ElasticSearchSetup,
  type ElasticSearchSetupOptions,
} from './elastic.ts';
// The only Elasticsearch client of the process; applications import it from here.
export * as elasticsearch from '@elastic/elasticsearch';
