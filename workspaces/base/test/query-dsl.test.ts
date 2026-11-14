import { describe, expect, it } from 'vitest';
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

describe('[9.1] the query DSL of Elasticsearch and OpenSearch', () => {
  it('[9.1.1] maps the fields with id as a keyword and a language as its analyzer', () => {
    expect(searchQueryDsl.properties(shape)).toEqual({
      id: { type: 'keyword' },
      title: { type: 'text', analyzer: 'turkish' },
      body: { type: 'text' },
      lang: { type: 'keyword' },
      price: { type: 'double' },
      at: { type: 'date', format: 'epoch_millis' },
    });
  });

  it('[9.1.2] matches the chunks in the weighted text fields, the last one as a prefix, a synonym as alternatives', () => {
    expect(searchQueryDsl.query(queryOf({ query: 'red car' }))).toEqual({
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

  it('[9.1.3] folds the clauses and groups into filters, a negation as must_not', () => {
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
    expect(dsl).toEqual({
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

  it('[9.1.4] sorts by relevance and the id without a sort, a missing value last with one', () => {
    expect(searchQueryDsl.sort(queryOf({}))).toEqual([
      { _score: { order: 'desc' } },
      { id: { order: 'asc' } },
    ]);
    expect(
      searchQueryDsl.sort(queryOf({ orderBy: [{ name: 'price', direction: 'desc' }] })),
    ).toEqual([{ price: { order: 'desc', missing: '_last' } }]);
  });

  it('[9.1.5] asks a terms aggregation per facet and reads its buckets', () => {
    const query = queryOf({ facets: ['lang', 'isNew'] });
    expect(searchQueryDsl.aggs(query)).toEqual({
      lang: { terms: { field: 'lang', size: SEARCH_FACET_VALUES } },
      isNew: { terms: { field: 'isNew', size: SEARCH_FACET_VALUES } },
    });
    expect(
      searchQueryDsl.facets(query, {
        lang: { buckets: [{ key: 'en', doc_count: 2 }] },
        isNew: { buckets: [{ key: 1, key_as_string: 'true', doc_count: 3 }] },
      }),
    ).toEqual({ lang: { en: 2 }, isNew: { true: 3 } });
  });
});
