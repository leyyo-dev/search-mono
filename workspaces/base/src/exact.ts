import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { SearchClause, SearchDocument, SearchIndexShape } from './base.ts';
import type { SearchFilterOp } from './search-filter-op.ts';

/**
 * The fields that keep the digests of the keywords of a document, for an engine whose filters
 * fold the case or drop the symbols of a text (Typesense, Meilisearch), so `ABC` would equal `abc`.
 * Equality and lists run on the SHA-256 digest of each value instead, lowercase hex, which no
 * folding changes. The digests of `code` are in `_k_code`; a declared field never starts with `_`.
 */
export interface SearchExact {
  /** The names of the digest fields of the keywords of an index. */
  names(shape: SearchIndexShape): string[];
  /** The digest field of a keyword or of `id`. */
  nameOf(field: string): string;
  /** Whether a field of a stored document is a digest, never given back. */
  isExact(field: string): boolean;
  /** The digests of a document, by the names of their fields; `withId` adds the one of its id. */
  digestsOf(
    document: SearchDocument,
    shape: SearchIndexShape,
    withId?: boolean,
  ): Record<string, string | string[]>;
  /**
   * What brings the digests of a stored document to its content: the digests to write, `null` for
   * one to remove; `undefined` when they are right.
   */
  patchOf(
    stored: SearchDocument,
    shape: SearchIndexShape,
    withId?: boolean,
  ): Record<string, unknown> | undefined;
  /** An equality or list clause of a keyword on its digests; any other clause as it is. */
  clauseOf(clause: SearchClause): SearchClause;
}

const PREFIX = '_k_';

/** The operators of a keyword that run on its digests. */
const OPS: readonly SearchFilterOp[] = [
  'eq',
  'not-eq',
  'in',
  'not-in',
  'includes',
  'intersects',
  'not-intersects',
];

class SearchExactImpl implements SearchExact {
  names(shape: SearchIndexShape): string[] {
    return Object.entries(shape.fields)
      .filter(([, f]) => f.type === 'keyword')
      .map(([n]) => this.nameOf(n));
  }

  nameOf(field: string): string {
    return `${PREFIX}${field}`;
  }

  isExact(field: string): boolean {
    return field.startsWith(PREFIX);
  }

  digestsOf(
    document: SearchDocument,
    shape: SearchIndexShape,
    withId = false,
  ): Record<string, string | string[]> {
    const digests: Record<string, string | string[]> = {};
    if (withId) {
      digests[this.nameOf('id')] = this._digest(document.id);
    }
    for (const [name, field] of Object.entries(shape.fields)) {
      const value = document[name];
      if (field.type !== 'keyword' || value === undefined || value === null) {
        continue;
      }
      digests[this.nameOf(name)] = Array.isArray(value)
        ? value.map((v: unknown) => this._digest(v))
        : this._digest(value);
    }
    return digests;
  }

  patchOf(
    stored: SearchDocument,
    shape: SearchIndexShape,
    withId = false,
  ): Record<string, unknown> | undefined {
    const wanted = this.digestsOf(stored, shape, withId);
    const patch: Record<string, unknown> = Object.fromEntries(
      Object.entries(wanted).filter(([k, v]) => !isDeepStrictEqual(stored[k], v)),
    );
    for (const name of this.names(shape)) {
      if (wanted[name] === undefined && (stored[name] ?? null) !== null) {
        patch[name] = null;
      }
    }
    return Object.keys(patch).length === 0 ? undefined : patch;
  }

  clauseOf(clause: SearchClause): SearchClause {
    return clause.type === 'keyword' && OPS.includes(clause.op)
      ? {
          ...clause,
          name: this.nameOf(clause.name),
          values: clause.values.map((v) => this._digest(v)),
        }
      : clause;
  }

  /** The digest of a value. */
  private _digest(value: unknown): string {
    return createHash('sha256').update(String(value)).digest('hex');
  }
}

/** The digests of keywords, for engines whose filters fold the texts. */
export const searchExact: SearchExact = new SearchExactImpl();
