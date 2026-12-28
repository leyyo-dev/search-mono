import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { SEARCH_INTERNAL_PARAMS } from './internal-params.ts';

/** Any other failure of the engine or its library. */
@ErrorDef(FQN, {
  message: 'Search engine {{connection}} failed ({{op}})',
  internalParams: SEARCH_INTERNAL_PARAMS,
})
export class SearchEngineError extends BaseError {}
