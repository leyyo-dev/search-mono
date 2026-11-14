import {
  BaseError,
  ErrorDef,
  GatewayTimeoutError,
  ServiceUnavailableError,
  TooManyRequestsError,
  UnprocessableContentError,
} from '@leyyo/core';

/**
 * The engine could not be reached, the connection broke or it failed on its side; retrying later
 * may help. The only class that marks an optional connection down (503).
 */
@ErrorDef({
  message: 'Search engine {{engine}} is unavailable ({{op}})',
  fqn: 'leyyo.search.SearchUnavailableError',
})
export class SearchUnavailableError extends ServiceUnavailableError {}

/**
 * The engine refused the credentials, or they have no right to what was asked: a problem of the
 * setup (500), not of the connection, so it never marks the connection down.
 */
@ErrorDef({
  message: 'Search engine {{engine}} refused the credentials or a grant ({{op}})',
  fqn: 'leyyo.search.SearchAuthenticationError',
})
export class SearchAuthenticationError extends BaseError {}

/**
 * One call ran out of time: the timeout of the connection (`timeoutMs`), of the library or of the
 * engine. Retrying later may help (504); the connection stays up.
 */
@ErrorDef({
  message: 'Search engine {{engine}} did not finish the call in time ({{op}})',
  fqn: 'leyyo.search.SearchTimeoutError',
})
export class SearchTimeoutError extends GatewayTimeoutError {}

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

/**
 * A `matches` value is longer than `SEARCH_PATTERN_MAX_LENGTH` characters (`limit`); the pattern
 * itself is kept only in the sensitive params.
 */
@ErrorDef({
  message: 'The pattern of {{field}} is longer than {{limit}} characters',
  fqn: 'leyyo.search.SearchPatternLengthError',
})
export class SearchPatternLengthError extends UnprocessableContentError {}

/**
 * A `matches` value is a regular expression (`/.../`): no engine takes one, so it is refused
 * rather than read as a wildcard pattern; the pattern itself is kept only in the sensitive params.
 */
@ErrorDef({
  message: 'The pattern of {{field}} may not be a regular expression',
  fqn: 'leyyo.search.SearchRegexRefusedError',
})
export class SearchRegexRefusedError extends UnprocessableContentError {}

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
  | typeof SearchTimeoutError
  | typeof SearchQuotaError
  | typeof SearchQueryError
  | typeof SearchEngineError;
