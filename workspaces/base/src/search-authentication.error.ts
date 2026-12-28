import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { SEARCH_INTERNAL_PARAMS } from './internal-params.ts';

/**
 * The engine refused the credentials, or they have no right to what was asked: a problem of the
 * setup (500), not of the connection, so it never marks the connection down.
 */
@ErrorDef(FQN, {
  message: 'Search engine {{connection}} refused the credentials or a grant ({{op}})',
  internalParams: SEARCH_INTERNAL_PARAMS,
})
export class SearchAuthenticationError extends BaseError {}
