import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from './namespace.ts';

/**
 * A `matches` value is longer than `SEARCH_PATTERN_MAX_LENGTH` characters (`limit`); the pattern
 * itself is kept only in the sensitive params.
 */
@ErrorDef(FQN, {
  message: 'The pattern of {{field}} is longer than {{limit}} characters',
})
export class SearchPatternLengthError extends UnprocessableContentError {}
