// The literals of the package get their FQNs here (the literal files hold only their
// lists): their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import { SearchConnectionScopeItems } from './search-connection-scope.ts';
import { SearchDirectionItems } from './search-direction.ts';
import { SearchFieldTypeItems } from './search-field-type.ts';
import { SearchFilterOpItems } from './search-filter-op.ts';
import { SearchLanguageItems } from './search-language.ts';

defineLiteral(SearchConnectionScopeItems, 'leyyo.search.SearchConnectionScope');
defineLiteral(SearchDirectionItems, 'leyyo.search.SearchDirection');
defineLiteral(SearchFieldTypeItems, 'leyyo.search.SearchFieldType');
defineLiteral(SearchFilterOpItems, 'leyyo.search.SearchFilterOp');
defineLiteral(SearchLanguageItems, 'leyyo.search.SearchLanguage');
