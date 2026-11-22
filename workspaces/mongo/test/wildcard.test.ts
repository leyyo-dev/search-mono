import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { searchMatcher, type SearchClause } from '@leyyo/search';
import { mongoWildcard } from '../src/wildcard.ts';

/** A `matches` clause on the field `s`. */
const clause = (pattern: string): SearchClause => ({
  name: 's',
  op: 'matches',
  values: [pattern],
  type: 'keyword',
  isArray: false,
});

/**
 * The atomic groups `(?>X)` of PCRE, which JavaScript lacks, in the form JavaScript runs the
 * same way: a lookahead (never backtracked into) that captures, and the capture.
 */
function jsOf(source: string): RegExp {
  let out = '';
  let index = 0;
  let group = 0;
  while (index < source.length) {
    if (source.startsWith('(?>', index)) {
      // The group holds escaped text and character classes, never a parenthesis of its own.
      let end = index + 3;
      let inClass = false;
      while (end < source.length && (inClass || source[end] !== ')')) {
        if (source[end] === '\\') {
          end++;
        } else if (source[end] === '[') {
          inClass = true;
        } else if (source[end] === ']') {
          inClass = false;
        }
        end++;
      }
      const name = `g${String(group++)}`;
      out += `(?=(?<${name}>${source.slice(index + 3, end)}))\\k<${name}>`;
      index = end + 1;
    } else {
      out += source.charAt(index);
      index++;
    }
  }
  return new RegExp(out, 'u');
}

describe('matches patterns for MongoDB', () => {
  test('[search-t266] the regular expression matches what the matcher matches', () => {
    const cases: [string, string][] = [
      ['a*c', 'abbc'],
      ['a*c', 'ab\nc'],
      ['a*c', 'abcd'],
      ['a?c', 'a\nc'],
      ['a?c', 'a😀c'],
      ['*', ''],
      ['?', ''],
      ['', 'a'],
      ['a.c', 'abc'],
      ['a(b)c', 'a(b)c'],
      ['a**b', 'ab'],
      ['*ab*ab*', 'xabyab'],
      ['*ab*ab*', 'xaby'],
      ['*a?c', 'abcabc'],
      ['*a?c', 'abcab'],
      ['ab*b', 'ab'],
      ['*aab', 'aaab'],
      ['abc', 'abc\n'],
      ['[a]*{2}', '[a]q{2}'],
      ['ART-?01', 'ART-X01'],
      ['*X', 'aX'],
    ];
    for (const [pattern, text] of cases) {
      assert.equal(
        jsOf(mongoWildcard.regexOf(pattern)).test(text),
        searchMatcher.matches({ id: 'd', s: text }, [clause(pattern)]),
        `${JSON.stringify(pattern)} ~ ${JSON.stringify(text)}`,
      );
    }
  });

  test('[search-t267] a pattern that keeps a backtracking engine busy ends at once', () => {
    const source = mongoWildcard.regexOf('*a*a*a*a*a*a*a*a*b');
    assert.doesNotMatch(source, /\.\*/);
    const regex = jsOf(source);
    const text = `${'a'.repeat(5000)}bX`;
    const started = performance.now();
    assert.equal(regex.test(text), false);
    assert.ok(performance.now() - started < 500);
    assert.equal(regex.test(`${'a'.repeat(5000)}b`), true);
    assert.equal(mongoWildcard.regexOf('a***b'), mongoWildcard.regexOf('a*b'));
  });
});
