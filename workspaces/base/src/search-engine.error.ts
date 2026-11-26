import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from './namespace.ts';

/** Any other failure of the engine or its library. */
@ErrorDef(FQN, {
  message: 'Search engine {{engine}} failed ({{op}})',
})
export class SearchEngineError extends BaseError {}
