import { describe, expect, it } from 'vitest';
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

describe('[2.1] en texts', () => {
  it('[2.1.1] every error class has a text', () => {
    const classes = [
      SearchAuthenticationError,
      SearchEngineError,
      SearchPatternLengthError,
      SearchQueryError,
      SearchQuotaError,
      SearchRegexRefusedError,
      SearchTimeoutError,
      SearchUnavailableError,
    ];
    expect(keysOf('leyyo.search.error')).toEqual(classes.map((c) => c.name).sort());
  });

  it('[2.1.2] every value of every literal has a text', () => {
    expect(keysOf('leyyo.search.SearchFieldType')).toEqual([...SearchFieldTypeItems].sort());
    expect(keysOf('leyyo.search.SearchLanguage')).toEqual([...SearchLanguageItems].sort());
    expect(keysOf('leyyo.search.SearchFilterOp')).toEqual([...SearchFilterOpItems].sort());
    expect(keysOf('leyyo.search.SearchDirection')).toEqual([...SearchDirectionItems].sort());
  });
});
