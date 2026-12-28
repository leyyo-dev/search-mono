import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { SEARCH_INTERNAL_PARAMS } from './internal-params.ts';

/**
 * The engine could not be reached, the connection broke or it failed on its side; retrying later
 * may help. The only class that marks an optional connection down (503).
 */
@ErrorDef(FQN, {
  message: 'Search engine {{connection}} is unavailable ({{op}})',
  internalParams: SEARCH_INTERNAL_PARAMS,
})
export class SearchUnavailableError extends ServiceUnavailableError {}
