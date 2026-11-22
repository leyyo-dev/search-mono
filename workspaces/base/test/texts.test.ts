import { describe, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import {
  SearchAuthenticationError,
  SearchDirectionItems,
  SearchEngineError,
  SearchFieldTypeItems,
  SearchFilterOpItems,
  SearchLanguageItems,
  SearchPatternLengthError,
  SearchQueryError,
  SearchQuotaError,
  SearchRegexRefusedError,
  SearchRequestError,
  SearchTimeoutError,
  SearchUnavailableError,
} from '@leyyo/search';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported literal and error class has its en texts (the leyyo `txt` rule).
const texts = en as Record<string, Record<string, string> | undefined>;

/** The keys of the texts of a root key, sorted. */
function keysOf(key: string): string[] {
  return Object.keys(texts[key] ?? {}).sort();
}

describe('en texts', () => {
  test('[search-t174] every error class has a text', () => {
    const classes = [
      SearchAuthenticationError,
      SearchEngineError,
      SearchPatternLengthError,
      SearchQueryError,
      SearchQuotaError,
      SearchRegexRefusedError,
      SearchRequestError,
      SearchTimeoutError,
      SearchUnavailableError,
    ];
    testMatch.same(keysOf('leyyo.search.error'), classes.map((c) => c.name).sort());
  });

  test('[search-t175] every value of every literal has a text', () => {
    testMatch.same(keysOf('leyyo.search.SearchFieldType'), [...SearchFieldTypeItems].sort());
    testMatch.same(keysOf('leyyo.search.SearchLanguage'), [...SearchLanguageItems].sort());
    testMatch.same(keysOf('leyyo.search.SearchFilterOp'), [...SearchFilterOpItems].sort());
    testMatch.same(keysOf('leyyo.search.SearchDirection'), [...SearchDirectionItems].sort());
  });
});
