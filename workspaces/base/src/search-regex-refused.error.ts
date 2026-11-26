import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from './namespace.ts';

/**
 * A `matches` value is a regular expression (`/.../`): no engine takes one, so it is refused
 * rather than read as a wildcard pattern; the pattern itself is kept only in the sensitive params.
 */
@ErrorDef(FQN, {
  message: 'The pattern of {{field}} may not be a regular expression',
})
export class SearchRegexRefusedError extends UnprocessableContentError {}
