import './guard.ts';
import './literals.ts';
import type { MetricBackend } from '@leyyo/core';

export {
  SEARCH_DEFAULT_NAME,
  SEARCH_FACET_VALUES,
  SEARCH_PATTERN_MAX_LENGTH,
  SearchBase,
  type SearchBaseLeyyo,
  type SearchOptions,
  type SearchRoot,
  type SearchSettings,
  type SearchClause,
  type SearchClauseGroup,
  type SearchCondition,
  type SearchFacets,
  type SearchHighlight,
  type SearchHighlights,
  type SearchObject,
  type SearchFilter,
  type SearchFold,
  type SearchGroup,
  type SearchWhere,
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
  type SearchWrite,
  type SearchWriteOptions,
  type SearchScalar,
  type SearchValue,
} from './base.ts';
export { SearchAuthenticationError } from './search-authentication.error.ts';
export { SearchEngineError } from './search-engine.error.ts';
export { SearchPatternLengthError } from './search-pattern-length.error.ts';
export { SearchQueryError } from './search-query.error.ts';
export { SearchQuotaError } from './search-quota.error.ts';
export { SearchRegexRefusedError } from './search-regex-refused.error.ts';
export { SearchRequestError } from './search-request.error.ts';
export { SearchTimeoutError } from './search-timeout.error.ts';
export { SearchUnavailableError } from './search-unavailable.error.ts';
export type { SearchErrorClass } from './base.ts';
export { SearchHost } from './host.ts';
export type { SearchHook } from './hooks.ts';
export { InjectSearch } from './inject.ts';
export { searchMatcher, type SearchMatcher } from './matcher.ts';
export { searchMetrics, type OperationResult, type SearchMetrics } from './metrics.ts';

/**
 * @deprecated The search base creates its metrics through `metricFactory` of `@leyyo/core` and
 * takes no factory any more; use `MetricBackend` of `@leyyo/core`. This alias goes away in the
 * next release.
 */
export type MetricFactory = MetricBackend;
export {
  SearchMemory,
  SearchMemorySetup,
  type MemorySearchData,
  type MemorySearchIndex,
} from './testing/memory.ts';
export { searches, type SearchBaseClass, type SearchPool } from './pool.ts';
export { searchQueryDsl, type SearchDslObject, type SearchQueryDsl } from './query-dsl.ts';
export { SearchDirectionItems, type SearchDirection } from './search-direction.ts';
export { SearchFieldTypeItems, type SearchFieldType } from './search-field-type.ts';
export { SearchFilterOpItems, type SearchFilterOp } from './search-filter-op.ts';
export { SearchLanguageItems, type SearchLanguage } from './search-language.ts';
export { SearchSetup, type SearchFactory, type SearchSetupLeyyo } from './setup.ts';
