import { ErrorDef, GatewayTimeoutError } from '@leyyo/core';
import { FQN } from './namespace.ts';

/**
 * One call ran out of time: the timeout of the connection (`timeoutMs`), of the library or of the
 * engine. Retrying later may help (504); the connection stays up.
 */
@ErrorDef(FQN, {
  message: 'Search engine {{connection}} did not finish the call in time ({{op}})',
})
export class SearchTimeoutError extends GatewayTimeoutError {}
