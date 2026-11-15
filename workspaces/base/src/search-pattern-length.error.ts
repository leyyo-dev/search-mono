import { ErrorDef, UnprocessableContentError } from '@leyyo/core';

/**
 * A `matches` value is longer than `SEARCH_PATTERN_MAX_LENGTH` characters (`limit`); the pattern
 * itself is kept only in the sensitive params.
 */
@ErrorDef({
  message: 'The pattern of {{field}} is longer than {{limit}} characters',
  fqn: 'leyyo.search.SearchPatternLengthError',
})
export class SearchPatternLengthError extends UnprocessableContentError {}
