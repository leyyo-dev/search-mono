import { ErrorDef, GatewayTimeoutError } from '@leyyo/core';

/**
 * One call ran out of time: the timeout of the connection (`timeoutMs`), of the library or of the
 * engine. Retrying later may help (504); the connection stays up.
 */
@ErrorDef({
  message: 'Search engine {{engine}} did not finish the call in time ({{op}})',
  fqn: 'leyyo.search.SearchTimeoutError',
})
export class SearchTimeoutError extends GatewayTimeoutError {}
