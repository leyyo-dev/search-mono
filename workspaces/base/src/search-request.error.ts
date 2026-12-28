import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { SEARCH_INTERNAL_PARAMS } from './internal-params.ts';

/**
 * A search request that does not fit the index (`g:pag.2.8`): an undeclared field, an operator
 * that is unknown or does not fit the field's type, a wrong number or type of values, a sort or a
 * facet on a field that cannot take it. The request comes from the user, so it is a 422, never a
 * developer error; `reason` says what is wrong.
 */
@ErrorDef(FQN, {
  message: 'The {{index}} search is invalid: {{reason}}',
  internalParams: SEARCH_INTERNAL_PARAMS,
})
export class SearchRequestError extends UnprocessableContentError {}
