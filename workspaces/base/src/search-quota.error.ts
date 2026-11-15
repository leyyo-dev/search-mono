import { ErrorDef, TooManyRequestsError } from '@leyyo/core';

/** A rate limit, a quota or a size limit of the engine stopped the call; retrying later may help. */
@ErrorDef({
  message: 'Search engine {{engine}} refused the call: a limit was reached ({{op}})',
  fqn: 'leyyo.search.SearchQuotaError',
})
export class SearchQuotaError extends TooManyRequestsError {}
