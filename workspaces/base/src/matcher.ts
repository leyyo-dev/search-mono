import type {
  SearchClause,
  SearchDocument,
  SearchFacets,
  SearchFilter,
  SearchOrder,
  SearchPage,
  SearchQuery,
  SearchScalar,
} from './base.ts';

/**
 * Filters, sorts and pages documents in the process, for the drivers that keep their documents
 * there (the memory engine, FlexSearch, Fuse.js). It reads documents as the engine keeps them:
 * dates as epoch milliseconds.
 */
export interface SearchMatcher {
  /**
   * Whether a document meets every item of the filter (a group by its join); one without the
   * field meets only the negations and `null`.
   */
  matches(document: SearchDocument, where: readonly SearchFilter[]): boolean;
  /** Compares two documents by the sort; a document without the field comes last. */
  compare(a: SearchDocument, b: SearchDocument, orderBy: readonly SearchOrder[]): number;
  /**
   * The page of a search over the documents the text matched (all of them for no query): the
   * clauses applied, sorted by the sort, or by the scores (higher first, then `id`) when the
   * query has no sort, and cut to the page.
   */
  page(
    documents: Iterable<SearchDocument>,
    query: SearchQuery,
    scores?: ReadonlyMap<string, number>,
  ): SearchPage;
  /** The counts of the values of the fields over the documents (a boolean as `true` / `false`). */
  facets(documents: Iterable<SearchDocument>, fields: readonly string[]): SearchFacets;
  /**
   * The folded words of a text (`fold`): runs of letters, digits and their combining marks, of any
   * script.
   */
  words(text: string): string[];
  /**
   * A word as the engine compares it: composed (NFC), lowercase, and the Turkish dotted `İ` as `i`
   * (`'İzmir'`, `'IZMIR'` and `'izmir'` are one word). The dotless `ı` stays a letter of its own
   * (`'ısparta'` is not `'isparta'`), and `I` lowercases to `i` whatever the language.
   */
  fold(word: string): string;
}

/** A word: letters and digits, with their combining marks (`i̇`, `é` written as `e` and an accent). */
const WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu;
/** `i` and the combining dot above: the lowercase of the Turkish `İ`. */
const DOTTED_I = /i\u0307/g;

class SearchMatcherImpl implements SearchMatcher {
  // The pattern of each `matches` clause, split once for all the documents of a search.
  private readonly _patterns = new WeakMap<SearchClause, readonly string[]>();

  matches(document: SearchDocument, where: readonly SearchFilter[]): boolean {
    return where.every((f) => this._passes(document, f));
  }

  /** Whether a document meets one item of a filter. */
  private _passes(document: SearchDocument, filter: SearchFilter): boolean {
    if ('join' in filter) {
      return filter.join === 'and'
        ? filter.items.every((i) => this._passes(document, i))
        : filter.items.some((i) => this._passes(document, i));
    }
    return this._meets(document[filter.name], filter);
  }

  /**
   * Whether a text matches a pattern of `*` (any text) and `?` (one character, by code point),
   * every other character as it is: two pointers that go back only to the last `*`, so a pattern
   * costs at most its length times the text's, never a backtracking blow-up.
   * @see Unicode
   */
  private _isLike(text: string, clause: SearchClause): boolean {
    const pattern = this._patternOf(clause);
    const chars = Array.from(text);
    let p = 0;
    let t = 0;
    let star = -1;
    let mark = 0;
    while (t < chars.length) {
      if (pattern[p] === '*') {
        star = p++;
        mark = t;
      } else if (p < pattern.length && (pattern[p] === '?' || pattern[p] === chars[t])) {
        p++;
        t++;
      } else if (star !== -1) {
        p = star + 1;
        t = ++mark;
      } else {
        return false;
      }
    }
    while (pattern[p] === '*') {
      p++;
    }
    return p === pattern.length;
  }

  /** The code points of a clause's pattern, split once for all the documents of a search. */
  private _patternOf(clause: SearchClause): readonly string[] {
    let pattern = this._patterns.get(clause);
    if (pattern === undefined) {
      pattern = Array.from(String(clause.values[0]));
      this._patterns.set(clause, pattern);
    }
    return pattern;
  }

  compare(a: SearchDocument, b: SearchDocument, orderBy: readonly SearchOrder[]): number {
    for (const { name, direction } of orderBy) {
      const x = a[name];
      const y = b[name];
      if (x === y) {
        continue;
      }
      if (x === undefined || x === null) {
        return 1;
      }
      if (y === undefined || y === null) {
        return -1;
      }
      const order = x < y ? -1 : x > y ? 1 : 0;
      if (order !== 0) {
        return direction === 'asc' ? order : -order;
      }
    }
    return 0;
  }

  page(
    documents: Iterable<SearchDocument>,
    query: SearchQuery,
    scores?: ReadonlyMap<string, number>,
  ): SearchPage {
    const found = [...documents].filter((d) => this.matches(d, query.where));
    if (query.orderBy.length > 0) {
      found.sort((a, b) => this.compare(a, b, query.orderBy));
    } else {
      found.sort(
        (a, b) =>
          (scores?.get(b.id) ?? 0) - (scores?.get(a.id) ?? 0) ||
          this.compare(a, b, [{ name: 'id', direction: 'asc' }]),
      );
    }
    return {
      items: found.slice(query.offset, query.offset + query.limit),
      total: found.length,
      ...(query.facets.length === 0 ? {} : { facets: this.facets(found, query.facets) }),
    };
  }

  facets(documents: Iterable<SearchDocument>, fields: readonly string[]): SearchFacets {
    // Maps, not objects: a value may be named `constructor` or `__proto__`.
    const counts = new Map(fields.map((f) => [f, new Map<string, number>()] as const));
    for (const document of documents) {
      for (const [field, bucket] of counts) {
        const value = document[field];
        const values = Array.isArray(value)
          ? value
          : value === undefined || value === null
            ? []
            : [value];
        // An array counts each of its values once.
        for (const v of new Set(values.map((i) => String(i)))) {
          bucket.set(v, (bucket.get(v) ?? 0) + 1);
        }
      }
    }
    return Object.fromEntries([...counts].map(([f, b]) => [f, Object.fromEntries(b)]));
  }

  words(text: string): string[] {
    return (this.fold(text).match(WORD) ?? []).filter((w) => w.length > 0);
  }

  fold(word: string): string {
    return word.normalize('NFC').toLowerCase().replace(DOTTED_I, 'i');
  }

  /** Whether the value of a field meets a clause. */
  private _meets(value: SearchDocument[string], clause: SearchClause): boolean {
    const { op, values } = clause;
    const [first, second] = values;
    const isMissing = value === undefined || value === null;
    if (op === 'null' || op === 'not-null') {
      return (op === 'null') === isMissing;
    }
    if (Array.isArray(value)) {
      const items = value as readonly SearchScalar[];
      switch (op) {
        case 'includes':
          return values.every((v) => items.includes(v));
        case 'intersects':
          return values.some((v) => items.includes(v));
        case 'not-intersects':
          return !values.some((v) => items.includes(v));
        case 'eq':
        case 'not-eq':
        case 'gt':
        case 'gte':
        case 'lt':
        case 'lte':
        case 'between':
        case 'in':
        case 'not-in':
        case 'starts':
        case 'contains':
        case 'matches':
          return false;
      }
    }
    const single = value as SearchScalar | null | undefined;
    const isPresent = single !== undefined && single !== null;
    switch (op) {
      case 'eq':
        return single === first;
      case 'not-eq':
        return single !== first;
      case 'gt':
        return isPresent && first !== undefined && single > first;
      case 'gte':
        return isPresent && first !== undefined && single >= first;
      case 'lt':
        return isPresent && first !== undefined && single < first;
      case 'lte':
        return isPresent && first !== undefined && single <= first;
      case 'between':
        return (
          isPresent &&
          first !== undefined &&
          second !== undefined &&
          single >= first &&
          single <= second
        );
      case 'in':
        return isPresent && values.includes(single);
      case 'not-in':
        return !isPresent || !values.includes(single);
      case 'starts':
        return typeof single === 'string' && single.startsWith(String(first));
      case 'contains':
        return typeof single === 'string' && single.includes(String(first));
      case 'matches':
        return typeof single === 'string' && this._isLike(single, clause);
      case 'includes':
      case 'intersects':
        return false;
      case 'not-intersects':
        return true;
    }
  }
}

/** Filters, sorts and pages documents in the process. */
export const searchMatcher: SearchMatcher = new SearchMatcherImpl();
