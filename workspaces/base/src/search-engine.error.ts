import { BaseError, ErrorDef } from '@leyyo/core';

/** Any other failure of the engine or its library. */
@ErrorDef({
  message: 'Search engine {{engine}} failed ({{op}})',
  fqn: 'leyyo.search.SearchEngineError',
})
export class SearchEngineError extends BaseError {}
