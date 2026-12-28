import { ErrorDef, TooManyRequestsError } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { SEARCH_INTERNAL_PARAMS } from './internal-params.ts';

/** A rate limit, a quota or a size limit of the engine stopped the call; retrying later may help. */
@ErrorDef(FQN, {
  message: 'Search engine {{connection}} refused the call: a limit was reached ({{op}})',
  internalParams: SEARCH_INTERNAL_PARAMS,
})
export class SearchQuotaError extends TooManyRequestsError {}
