import { BaseError, ErrorDef } from '@leyyo/core';

/**
 * The call is wrong for the engine: an index that does not exist, a field of another type, a
 * filter the engine cannot run.
 */
@ErrorDef({
  message: 'Search engine {{engine}} could not run the call ({{op}})',
  fqn: 'leyyo.search.SearchQueryError',
})
export class SearchQueryError extends BaseError {}
