import type {
  SearchClause,
  SearchDocument,
  SearchOrder,
  SearchPage,
  SearchQuery,
  SearchScalar,
} from './engine.ts';

/**
 * Filters, sorts and pages documents in the process, for the drivers that keep their documents
 * there (the memory engine, FlexSearch, Fuse.js). It reads documents as the engine keeps them:
 * dates as epoch milliseconds.
 */
export interface SearchMatcher {
  /** Whether a document meets every clause; one without the field meets only the negations. */
  matches(document: SearchDocument, where: readonly SearchClause[]): boolean;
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
  /** The lowercase words of a text: runs of letters and digits of any script. */
  words(text: string): string[];
}

const WORD = /[\p{L}\p{N}]+/gu;

class SearchMatcherImpl implements SearchMatcher {
  matches(document: SearchDocument, where: readonly SearchClause[]): boolean {
    return where.every((c) => this._meets(document[c.name], c));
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
    };
  }

  words(text: string): string[] {
    return (text.toLowerCase().match(WORD) ?? []).filter((w) => w.length > 0);
  }

  /** Whether the value of a field meets a clause. */
  private _meets(value: SearchDocument[string], clause: SearchClause): boolean {
    const { op, values } = clause;
    const [first, second] = values;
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
