import { ErrorDef, TooManyRequestsError } from '@leyyo/core';
import { FQN } from './namespace.ts';

/** A rate limit, a quota or a size limit of the engine stopped the call; retrying later may help. */
@ErrorDef(FQN, {
  message: 'Search engine {{connection}} refused the call: a limit was reached ({{op}})',
})
export class SearchQuotaError extends TooManyRequestsError {}
