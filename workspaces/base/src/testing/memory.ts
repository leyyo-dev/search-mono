import type { HookSet } from '@leyyo/core';
import { SearchQueryError } from '../search-query.error.ts';
import type { SearchErrorClass } from '../base.ts';
import type { SearchHook } from '../hooks.ts';
import { searchMatcher } from '../matcher.ts';
import { SearchSetup } from '../setup.ts';
import {
  SearchBase,
  type SearchOptions,
  type SearchSettings,
  type SearchDocument,
  type SearchIndexShape,
  type SearchPage,
  type SearchQuery,
} from '../base.ts';

/** An index of the memory engine: its shape and its documents by id. */
export interface MemorySearchIndex {
  /** The fields of the index. */
  shape: SearchIndexShape;
  /** The documents, by id, dates as epoch milliseconds. */
  readonly documents: Map<string, SearchDocument>;
}

/** The indexes of a memory engine, by name; the `native` of `SearchMemory`. */
export type MemorySearchData = Map<string, MemorySearchIndex>;

/** The setup of `SearchMemory`: `.configure({})`, `.attach()`. */
export class SearchMemorySetup extends SearchSetup<SearchMemory, SearchOptions> {}

/**
 * A search engine in the process, for tests and small sets (`prv.6.8`):
 * `SearchMemory.create().configure({}).attach()`. It has no config: `.configure(...)` takes only
 * options. It reads every document: a query matches a document when each of its words starts a
 * word of the document's `text` fields, and the documents with more whole words first. No typo
 * tolerance, stemming or language rules. Its documents are gone when it closes.
 */
export class SearchMemory extends SearchBase<MemorySearchData> {
  /** Counts facets in the process (`searchMatcher`). */
  override readonly hasFacets: boolean = true;
  /** Keeps its records in the process, like its documents. */
  protected override readonly keepsRecordsInProcess: boolean = true;
  /** Opens at start unless `eager: false` (or `SEARCH_EAGER`) says otherwise. */
  static override defaultEager = true;
  /** The setup of a memory engine. */
  static create(name?: string): SearchMemorySetup {
    return new SearchMemorySetup(
      name,
      (settings, n, _library, hooks) => new SearchMemory(n, settings, hooks),
      undefined,
    );
  }

  protected constructor(
    name: string,
    settings: SearchSettings<SearchOptions, SearchOptions>,
    hooks: HookSet<SearchHook> | undefined,
  ) {
    super('memory', name, settings, undefined, hooks);
  }

  protected open(): Promise<MemorySearchData> {
    return Promise.resolve(new Map<string, MemorySearchIndex>());
  }

  protected shut(native: MemorySearchData): Promise<void> {
    native.clear();
    return Promise.resolve();
  }

  protected check(): Promise<void> {
    return Promise.resolve();
  }

  protected existsIndex(native: MemorySearchData, index: string): Promise<boolean> {
    return Promise.resolve(native.has(index));
  }

  protected makeIndex(
    native: MemorySearchData,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    native.set(index, { shape, documents: new Map() });
    return Promise.resolve();
  }

  protected updateIndex(
    native: MemorySearchData,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    this._indexOf(native, index, 'ensure-index').shape = shape;
    return Promise.resolve();
  }

  protected removeIndex(native: MemorySearchData, index: string): Promise<void> {
    native.delete(index);
    return Promise.resolve();
  }

  protected upsertDocuments(
    native: MemorySearchData,
    index: string,
    documents: readonly SearchDocument[],
  ): Promise<void> {
    const { documents: stored } = this._indexOf(native, index, 'upsert');
    for (const document of documents) {
      stored.set(document.id, structuredClone(document));
    }
    return Promise.resolve();
  }

  protected fetchDocuments(
    native: MemorySearchData,
    index: string,
    ids: readonly string[],
  ): Promise<SearchDocument[]> {
    const { documents } = this._indexOf(native, index, 'get');
    return Promise.resolve(ids.flatMap((i) => documents.get(i) ?? []));
  }

  protected deleteDocuments(
    native: MemorySearchData,
    index: string,
    ids: readonly string[],
  ): Promise<void> {
    const { documents } = this._indexOf(native, index, 'delete');
    for (const id of ids) {
      documents.delete(id);
    }
    return Promise.resolve();
  }

  protected countDocuments(native: MemorySearchData, index: string): Promise<number> {
    return Promise.resolve(this._indexOf(native, index, 'count').documents.size);
  }

  protected searchDocuments(
    native: MemorySearchData,
    index: string,
    query: SearchQuery,
  ): Promise<SearchPage> {
    const { documents } = this._indexOf(native, index, 'search');
    if (query.query === '') {
      return Promise.resolve(searchMatcher.page(documents.values(), query));
    }
    const words = searchMatcher.words(query.query);
    const scores = new Map<string, number>();
    for (const document of documents.values()) {
      const score = this._scoreOf(document, words, query);
      if (score !== undefined) {
        scores.set(document.id, score);
      }
    }
    const found = [...documents.values()].filter((d) => scores.has(d.id));
    return Promise.resolve(searchMatcher.page(found, query, scores));
  }

  protected errorClassOf(): SearchErrorClass | undefined {
    return undefined;
  }

  /**
   * The index of the name.
   * @throws {SearchQueryError} when it does not exist.
   */
  private _indexOf(native: MemorySearchData, index: string, op: string): MemorySearchIndex {
    const found = native.get(index);
    if (found === undefined) {
      throw new SearchQueryError({
        connection: this.name,
        driver: this.tech,
        op,
        index,
        reason: 'no-index',
      });
    }
    return found;
  }

  /**
   * How well a document matches the words of a query: the number of whole words, or `undefined`
   * when a word starts none of its words.
   */
  private _scoreOf(
    document: SearchDocument,
    words: readonly string[],
    query: SearchQuery,
  ): number | undefined {
    const own = new Set<string>();
    for (const [name, field] of Object.entries(query.shape.fields)) {
      const value = document[name];
      if (field.type === 'text' && value !== undefined && value !== null) {
        const texts = Array.isArray(value) ? value : [value];
        for (const text of texts) {
          searchMatcher.words(String(text)).forEach((w) => own.add(w));
        }
      }
    }
    let score = 0;
    for (const word of words) {
      if (own.has(word)) {
        score += 1;
      } else if (![...own].some((w) => w.startsWith(word))) {
        return undefined;
      }
    }
    return score;
  }
}
