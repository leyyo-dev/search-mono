import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { testMatch } from '@leyyo/core/testing';
import { searchExact, type SearchIndexShape } from '@leyyo/search';

const digestOf = (value: string): string => createHash('sha256').update(value).digest('hex');

describe('the digests of keywords', () => {
  test('[search-t450] gives the digests of keywords, what a stored document lacks of them, and clauses on them', () => {
    const shape: SearchIndexShape = {
      fields: {
        code: { type: 'keyword', isArray: false, weight: 1 },
        tags: { type: 'keyword', isArray: true, weight: 1 },
        title: { type: 'text', isArray: false, weight: 1 },
      },
      synonyms: [],
    };
    const document = { id: 'a', code: 'ABC', title: 'x' };
    testMatch.same(searchExact.names(shape), ['_k_code', '_k_tags']);
    testMatch.same(searchExact.digestsOf(document, shape), { _k_code: digestOf('ABC') });
    testMatch.same(searchExact.patchOf(document, shape, true), {
      _k_id: digestOf('a'),
      _k_code: digestOf('ABC'),
    });
    // The digest of a value the document lost goes; right digests need nothing.
    testMatch.same(
      searchExact.patchOf({ ...document, _k_code: digestOf('ABC'), _k_tags: ['x'] }, shape),
      { _k_tags: null },
    );
    assert.equal(
      searchExact.patchOf({ ...document, _k_code: digestOf('ABC'), _k_tags: null }, shape),
      undefined,
    );
    const clause = { name: 'code', op: 'eq', values: ['ABC'], type: 'keyword', isArray: false };
    testMatch.like(searchExact.clauseOf({ ...clause, op: 'eq', type: 'keyword' }), {
      name: '_k_code',
      values: [digestOf('ABC')],
    });
    testMatch.like(searchExact.clauseOf({ ...clause, op: 'null', type: 'keyword' }), {
      name: 'code',
    });
  });
});
