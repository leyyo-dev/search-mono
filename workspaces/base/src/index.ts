import './guard.ts';
import './literals.ts';

export {
  SearchEngine,
  type SearchClause,
  type SearchCondition,
  type SearchDocument,
  type SearchField,
  type SearchFieldSpec,
  type SearchIndexShape,
  type SearchIndexSpec,
  type SearchOrder,
  type SearchPage,
  type SearchQuery,
  type SearchRequest,
  type SearchResult,
  type SearchScalar,
  type SearchValue,
} from './engine.ts';
export {
  SearchAuthenticationError,
  SearchEngineError,
  SearchQueryError,
  SearchQuotaError,
  SearchUnavailableError,
  type SearchErrorClass,
} from './errors.ts';
export { SearchHost } from './host.ts';
export { InjectSearch } from './inject.ts';
export { searchMatcher, type SearchMatcher } from './matcher.ts';
export {
  searchMetrics,
  type MetricFactory,
  type OperationResult,
  type SearchMetrics,
} from './metrics.ts';
export {
  MemorySearchEngine,
  MemorySearchSetup,
  type MemorySearchData,
  type MemorySearchIndex,
  type MemorySearchSetupOptions,
} from './memory.ts';
export { searches, type SearchEngineClass, type SearchPool } from './pool.ts';
export { SearchDirectionItems, type SearchDirection } from './search-direction.ts';
export { SearchFieldTypeItems, type SearchFieldType } from './search-field-type.ts';
export { SearchFilterOpItems, type SearchFilterOp } from './search-filter-op.ts';
export {
  SearchSetup,
  type SearchFactory,
  type SearchOptions,
  type SearchSetupOptions,
} from './setup.ts';
