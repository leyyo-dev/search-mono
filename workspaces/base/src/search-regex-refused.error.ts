import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { SEARCH_INTERNAL_PARAMS } from './internal-params.ts';

/**
 * A `matches` value is a regular expression (`/.../`): no engine takes one, so it is refused
 * rather than read as a wildcard pattern; the pattern itself is kept only in the sensitive params.
 */
@ErrorDef(FQN, {
  message: 'The pattern of {{field}} may not be a regular expression',
  internalParams: SEARCH_INTERNAL_PARAMS,
})
export class SearchRegexRefusedError extends UnprocessableContentError {}
