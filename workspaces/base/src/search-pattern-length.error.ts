import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { SEARCH_INTERNAL_PARAMS } from './internal-params.ts';

/**
 * A `matches` value is longer than `SEARCH_PATTERN_MAX_LENGTH` characters (`limit`); the pattern
 * itself is kept only in the sensitive params.
 */
@ErrorDef(FQN, {
  message: 'The pattern of {{field}} is longer than {{limit}} characters',
  internalParams: SEARCH_INTERNAL_PARAMS,
})
export class SearchPatternLengthError extends UnprocessableContentError {}
