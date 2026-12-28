// The literals of the package get their FQNs here (the literal files hold only their
// lists): their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import { SearchConnectionScopeItems } from './search-connection-scope.ts';
import { SearchDirectionItems } from './search-direction.ts';
import { SearchFieldTypeItems } from './search-field-type.ts';
import { SearchFilterOpItems } from './search-filter-op.ts';
import { SearchLanguageItems } from './search-language.ts';
import { FQN } from './leyyo/namespace.ts';

defineLiteral(SearchConnectionScopeItems, FQN.of('SearchConnectionScope'));
defineLiteral(SearchDirectionItems, FQN.of('SearchDirection'));
defineLiteral(SearchFieldTypeItems, FQN.of('SearchFieldType'));
defineLiteral(SearchFilterOpItems, FQN.of('SearchFilterOp'));
defineLiteral(SearchLanguageItems, FQN.of('SearchLanguage'));
