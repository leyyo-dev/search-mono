import { BaseError, ErrorDef, ServiceUnavailableError, TooManyRequestsError } from '@leyyo/core';

/**
 * The engine could not be reached, the connection broke or the call timed out; retrying later may
 * help.
 */
@ErrorDef({
  message: 'Search engine {{engine}} is unavailable ({{op}})',
  fqn: 'leyyo.search.SearchUnavailableError',
})
export class SearchUnavailableError extends ServiceUnavailableError {}

/** The engine refused the credentials, or they have no right to what was asked. */
@ErrorDef({
  message: 'Search engine {{engine}} refused the credentials ({{op}})',
  fqn: 'leyyo.search.SearchAuthenticationError',
})
export class SearchAuthenticationError extends ServiceUnavailableError {}

/** A rate limit, a quota or a size limit of the engine stopped the call; retrying later may help. */
@ErrorDef({
  message: 'Search engine {{engine}} refused the call: a limit was reached ({{op}})',
  fqn: 'leyyo.search.SearchQuotaError',
})
export class SearchQuotaError extends TooManyRequestsError {}

/**
 * The call is wrong for the engine: an index that does not exist, a field of another type, a
 * filter the engine cannot run.
 */
@ErrorDef({
  message: 'Search engine {{engine}} could not run the call ({{op}})',
  fqn: 'leyyo.search.SearchQueryError',
})
export class SearchQueryError extends BaseError {}

/** Any other failure of the engine or its library. */
@ErrorDef({
  message: 'Search engine {{engine}} failed ({{op}})',
  fqn: 'leyyo.search.SearchEngineError',
})
export class SearchEngineError extends BaseError {}

/** One of the error classes of the package; a driver maps the errors of its library to them. */
export type SearchErrorClass =
  | typeof SearchUnavailableError
  | typeof SearchAuthenticationError
  | typeof SearchQuotaError
  | typeof SearchQueryError
  | typeof SearchEngineError;
