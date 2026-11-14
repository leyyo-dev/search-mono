import type {
  SearchClause,
  SearchFacets,
  SearchFilter,
  SearchIndexShape,
  SearchQuery,
} from './base.ts';
import { SEARCH_FACET_VALUES } from './base.ts';
import { searchMatcher } from './matcher.ts';
import type { SearchFieldType } from './search-field-type.ts';
import type { SearchLanguage } from './search-language.ts';

/**
 * A piece of the query DSL of Elasticsearch and OpenSearch (a query, a mapped property, a sort
 * item, an aggregation) as plain JSON; a driver casts it to the type of its client.
 */
export type SearchDslObject = Record<string, unknown>;

/**
 * Translates searches and index shapes into the query DSL that Elasticsearch and OpenSearch share,
 * so both drivers send the same queries and mappings. The id is the document's `_id` and the
 * `keyword` field `id`; dates are `date` fields of epoch milliseconds.
 */
export interface SearchQueryDsl {
  /** The source field that keeps the id, so it can be sorted on (`_id` cannot). */
  readonly idKey: string;
  /**
   * The query of a search: every chunk of the text in some `text` field (weighted `title^3`, a
   * synonym group as alternatives, fuzzy with typos), the last one as a prefix, and the clauses
   * as filters.
   */
  query(query: SearchQuery): SearchDslObject;
  /** The sort of a search; relevance and then the id for none, a missing value last. */
  sort(query: SearchQuery): SearchDslObject[];
  /** A terms aggregation per facet of a search, its values as their keys. */
  aggs(query: SearchQuery): Record<string, SearchDslObject>;
  /** The counts of the buckets of the facet aggregations (a boolean by its `key_as_string`). */
  facets(query: SearchQuery, aggregations: unknown): SearchFacets;
  /** The mapped properties of a shape, with `id`; a text field with a language gets its analyzer. */
  properties(shape: SearchIndexShape): Record<string, SearchDslObject>;
}

/** A text chunk of a query worth searching: it has a letter or a digit. */
const WORDY = /[\p{L}\p{N}]/u;

const PROPERTIES: Readonly<Record<SearchFieldType, SearchDslObject>> = {
  text: { type: 'text' },
  keyword: { type: 'keyword' },
  number: { type: 'double' },
  boolean: { type: 'boolean' },
  date: { type: 'date', format: 'epoch_millis' },
};

/** The built-in language analyzer of a language. */
const ANALYZERS: Readonly<Record<SearchLanguage, string>> = {
  en: 'english',
  tr: 'turkish',
  de: 'german',
  fr: 'french',
  es: 'spanish',
  it: 'italian',
  pt: 'portuguese',
  nl: 'dutch',
  ru: 'russian',
};

class SearchQueryDslImpl implements SearchQueryDsl {
  readonly idKey: string = 'id';

  query(query: SearchQuery): SearchDslObject {
    const filter = query.where.map((f) => this._fold(f));
    const must: SearchDslObject[] = [];
    if (query.query !== '') {
      const fields = Object.entries(query.shape.fields)
        .filter(([, f]) => f.type === 'text')
        .map(([name, f]) => (f.weight === 1 ? name : `${name}^${String(f.weight)}`));
      const chunks = query.query.split(/\s+/).filter((c) => WORDY.test(c));
      if (fields.length === 0) {
        must.push({ match_none: {} });
      }
      const isFuzzy = query.shape.typos === true;
      chunks.forEach((chunk, position) => {
        const isLast = position === chunks.length - 1;
        const alike = this._alikeOf(query.shape, chunk);
        must.push(
          alike === undefined
            ? this._matchOf(chunk, fields, isLast, isFuzzy)
            : {
                bool: {
                  should: alike.map((w) => this._matchOf(w, fields, isLast, isFuzzy)),
                  minimum_should_match: 1,
                },
              },
        );
      });
    }
    return { bool: { must, filter } };
  }

  sort(query: SearchQuery): SearchDslObject[] {
    if (query.orderBy.length === 0) {
      return [{ _score: { order: 'desc' } }, { [this.idKey]: { order: 'asc' } }];
    }
    return query.orderBy.map((o) => ({ [o.name]: { order: o.direction, missing: '_last' } }));
  }

  aggs(query: SearchQuery): Record<string, SearchDslObject> {
    return Object.fromEntries(
      query.facets.map((f) => [f, { terms: { field: f, size: SEARCH_FACET_VALUES } }]),
    );
  }

  facets(query: SearchQuery, aggregations: unknown): SearchFacets {
    const found = (aggregations ?? {}) as Record<
      string,
      { buckets?: { key: unknown; key_as_string?: string; doc_count: number }[] }
    >;
    return Object.fromEntries(
      query.facets.map((f) => [
        f,
        Object.fromEntries(
          (found[f]?.buckets ?? []).map((b) => [b.key_as_string ?? String(b.key), b.doc_count]),
        ),
      ]),
    );
  }

  properties(shape: SearchIndexShape): Record<string, SearchDslObject> {
    const properties: Record<string, SearchDslObject> = { [this.idKey]: { type: 'keyword' } };
    for (const [name, field] of Object.entries(shape.fields)) {
      properties[name] =
        field.language === undefined
          ? PROPERTIES[field.type]
          : { type: 'text', analyzer: ANALYZERS[field.language] };
    }
    return properties;
  }

  /** An item of the filter as a query: a group as a `bool` of its items. */
  private _fold(filter: SearchFilter): SearchDslObject {
    if ('join' in filter) {
      const parts = filter.items.map((i) => this._fold(i));
      return filter.join === 'and'
        ? { bool: { filter: parts } }
        : { bool: { should: parts, minimum_should_match: 1 } };
    }
    return this._leafOf(filter);
  }

  /** The group of synonyms of a chunk of one word; none when it has none. */
  private _alikeOf(shape: SearchIndexShape, chunk: string): readonly string[] | undefined {
    const words = searchMatcher.words(chunk);
    const [word] = words;
    return words.length === 1 && word !== undefined
      ? shape.synonyms.find((g) => g.includes(word))
      : undefined;
  }

  /**
   * The match of a chunk in the text fields: all its words in one of them, the last chunk also as a
   * prefix; with typos a word may be an edit or two away (`fuzziness: 'AUTO'`, which
   * `cross_fields` cannot take, so `best_fields` then).
   */
  private _matchOf(
    chunk: string,
    fields: string[],
    isLast: boolean,
    isFuzzy: boolean,
  ): SearchDslObject {
    const fuzzy: SearchDslObject = {
      multi_match: {
        query: chunk,
        fields,
        type: 'best_fields',
        operator: 'and',
        fuzziness: 'AUTO',
      },
    };
    if (!isLast) {
      return isFuzzy
        ? fuzzy
        : { multi_match: { query: chunk, fields, type: 'cross_fields', operator: 'and' } };
    }
    const prefix: SearchDslObject = {
      multi_match: {
        query: chunk,
        fields,
        type: 'bool_prefix',
        operator: 'and',
        ...(isFuzzy ? { fuzziness: 'AUTO' } : {}),
      },
    };
    return isFuzzy ? { bool: { should: [prefix, fuzzy], minimum_should_match: 1 } } : prefix;
  }

  /** A clause as a query: a negation as the exclusion of what it names. */
  private _leafOf(clause: SearchClause): SearchDslObject {
    const negation = this._negationOf(clause);
    return negation.length > 0
      ? { bool: { must_not: negation } }
      : (this._filterOf(clause) ?? { match_all: {} });
  }

  /** The filter of a clause; `undefined` for a negation. */
  private _filterOf(clause: SearchClause): SearchDslObject | undefined {
    const { name, op, values } = clause;
    const [first, second] = values;
    switch (op) {
      case 'eq':
        return { term: { [name]: { value: first ?? '' } } };
      case 'in':
      case 'intersects':
        return { terms: { [name]: [...values] } };
      case 'includes':
        return { bool: { filter: values.map((v) => ({ term: { [name]: { value: v } } })) } };
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte':
        // Only numbers and dates (epoch milliseconds) take a range.
        return { range: { [name]: { [op]: first as number } } };
      case 'between':
        return { range: { [name]: { gte: first as number, lte: second as number } } };
      case 'starts':
        return { prefix: { [name]: { value: String(first) } } };
      // A wildcard pattern has `*`, `?` and the `\\` that escapes them.
      case 'contains':
        return {
          wildcard: { [name]: { value: `*${String(first).replace(/[\\*?]/g, '\\$&')}*` } },
        };
      case 'matches':
        return { wildcard: { [name]: { value: String(first).replaceAll('\\', '\\\\') } } };
      case 'not-null':
        return { exists: { field: name } };
      case 'not-eq':
      case 'not-in':
      case 'not-intersects':
      case 'null':
        return undefined;
    }
  }

  /** The excluding filter of a negation; none for another clause. */
  private _negationOf(clause: SearchClause): SearchDslObject[] {
    const { name, op, values } = clause;
    switch (op) {
      case 'not-eq':
      case 'not-in':
      case 'not-intersects':
        return [{ terms: { [name]: [...values] } }];
      case 'null':
        return [{ exists: { field: name } }];
      case 'eq':
      case 'in':
      case 'intersects':
      case 'includes':
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte':
      case 'between':
      case 'starts':
      case 'contains':
      case 'matches':
      case 'not-null':
        return [];
    }
  }
}

/** The query DSL of Elasticsearch and OpenSearch, shared by their drivers. */
export const searchQueryDsl: SearchQueryDsl = new SearchQueryDslImpl();
