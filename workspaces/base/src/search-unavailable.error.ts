import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';

/**
 * The engine could not be reached, the connection broke or it failed on its side; retrying later
 * may help. The only class that marks an optional connection down (503).
 */
@ErrorDef({
  message: 'Search engine {{engine}} is unavailable ({{op}})',
  fqn: 'leyyo.search.SearchUnavailableError',
})
export class SearchUnavailableError extends ServiceUnavailableError {}
