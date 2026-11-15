import { BaseError, ErrorDef } from '@leyyo/core';

/**
 * The engine refused the credentials, or they have no right to what was asked: a problem of the
 * setup (500), not of the connection, so it never marks the connection down.
 */
@ErrorDef({
  message: 'Search engine {{engine}} refused the credentials or a grant ({{op}})',
  fqn: 'leyyo.search.SearchAuthenticationError',
})
export class SearchAuthenticationError extends BaseError {}
