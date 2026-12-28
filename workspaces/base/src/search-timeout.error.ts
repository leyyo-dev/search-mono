import { ErrorDef, GatewayTimeoutError } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { SEARCH_INTERNAL_PARAMS } from './internal-params.ts';

/**
 * One call ran out of time: the timeout of the connection (`timeoutMs`), of the library or of the
 * engine. Retrying later may help (504); the connection stays up.
 */
@ErrorDef(FQN, {
  message: 'Search engine {{connection}} did not finish the call in time ({{op}})',
  internalParams: SEARCH_INTERNAL_PARAMS,
})
export class SearchTimeoutError extends GatewayTimeoutError {}
