import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from './namespace.ts';

/**
 * The call is wrong for the engine: an index that does not exist, a field of another type, a
 * filter the engine cannot run.
 */
@ErrorDef(FQN, {
  message: 'Search engine {{connection}} could not run the call ({{op}})',
})
export class SearchQueryError extends BaseError {}
