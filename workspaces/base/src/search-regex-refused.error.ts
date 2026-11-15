import { ErrorDef, UnprocessableContentError } from '@leyyo/core';

/**
 * A `matches` value is a regular expression (`/.../`): no engine takes one, so it is refused
 * rather than read as a wildcard pattern; the pattern itself is kept only in the sensitive params.
 */
@ErrorDef({
  message: 'The pattern of {{field}} may not be a regular expression',
  fqn: 'leyyo.search.SearchRegexRefusedError',
})
export class SearchRegexRefusedError extends UnprocessableContentError {}
