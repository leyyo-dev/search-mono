import { describe, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import {
  SEARCH_FACET_VALUES,
  searchQueryDsl,
  type SearchIndexShape,
  type SearchQuery,
} from '@leyyo/search';

const shape: SearchIndexShape = {
  fields: {
    title: { type: 'text', isArray: false, weight: 3, language: 'tr' },
    body: { type: 'text', isArray: false, weight: 1 },
    lang: { type: 'keyword', isArray: false, weight: 1 },
    price: { type: 'number', isArray: false, weight: 1 },
    at: { type: 'date', isArray: false, weight: 1 },
  },
  synonyms: [['car', 'auto']],
};

const queryOf = (over: Partial<SearchQuery>): SearchQuery => ({
  query: '',
  where: [],
  orderBy: [],
  limit: 10,
  offset: 0,
  facets: [],
  shape,
  ...over,
});

describe('the query DSL of Elasticsearch and OpenSearch', () => {
  test('[search-t169] maps the fields with id as a keyword and a language as its analyzer', () => {
    testMatch.same(searchQueryDsl.properties(shape), {
      id: { type: 'keyword' },
      title: { type: 'text', analyzer: 'turkish' },
      body: { type: 'text' },
      lang: { type: 'keyword' },
      price: { type: 'double' },
      at: { type: 'date', format: 'epoch_millis' },
    });
  });

  test('[search-t170] matches the chunks in the weighted text fields, the last one as a prefix, a synonym as alternatives', () => {
    testMatch.same(searchQueryDsl.query(queryOf({ query: 'red car' })), {
      bool: {
        must: [
          {
            multi_match: {
              query: 'red',
              fields: ['title^3', 'body'],
              type: 'cross_fields',
              operator: 'and',
            },
          },
          {
            bool: {
              should: ['car', 'auto'].map((w) => ({
                multi_match: {
                  query: w,
                  fields: ['title^3', 'body'],
                  type: 'bool_prefix',
                  operator: 'and',
                },
              })),
              minimum_should_match: 1,
            },
          },
        ],
        filter: [],
      },
    });
  });

  test('[search-t171] folds the clauses and groups into filters, a negation as must_not', () => {
    const dsl = searchQueryDsl.query(
      queryOf({
        where: [
          {
            join: 'or',
            items: [
              { name: 'lang', op: 'eq', values: ['en'], type: 'keyword', isArray: false },
              { name: 'price', op: 'between', values: [1, 5], type: 'number', isArray: false },
            ],
          },
          { name: 'lang', op: 'not-in', values: ['de'], type: 'keyword', isArray: false },
          { name: 'body', op: 'contains', values: ['a*b'], type: 'keyword', isArray: false },
        ],
      }),
    );
    testMatch.same(dsl, {
      bool: {
        must: [],
        filter: [
          {
            bool: {
              should: [
                { term: { lang: { value: 'en' } } },
                { range: { price: { gte: 1, lte: 5 } } },
              ],
              minimum_should_match: 1,
            },
          },
          { bool: { must_not: [{ terms: { lang: ['de'] } }] } },
          { wildcard: { body: { value: '*a\\*b*' } } },
        ],
      },
    });
  });

  test('[search-t172] sorts by relevance and the id without a sort, a missing value last with one', () => {
    testMatch.same(searchQueryDsl.sort(queryOf({})), [
      { _score: { order: 'desc' } },
      { id: { order: 'asc' } },
    ]);
    testMatch.same(
      searchQueryDsl.sort(queryOf({ orderBy: [{ name: 'price', direction: 'desc' }] })),
      [{ price: { order: 'desc', missing: '_last' } }],
    );
  });

  test('[search-t173] asks a terms aggregation per facet and reads its buckets', () => {
    const query = queryOf({ facets: ['lang', 'isNew'] });
    testMatch.same(searchQueryDsl.aggs(query), {
      lang: { terms: { field: 'lang', size: SEARCH_FACET_VALUES } },
      isNew: { terms: { field: 'isNew', size: SEARCH_FACET_VALUES } },
    });
    testMatch.same(
      searchQueryDsl.facets(query, {
        lang: { buckets: [{ key: 'en', doc_count: 2 }] },
        isNew: { buckets: [{ key: 1, key_as_string: 'true', doc_count: 3 }] },
      }),
      { lang: { en: 2 }, isNew: { true: 3 } },
    );
  });
});
