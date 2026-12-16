import type Fuse from 'fuse.js';
import type { IFuseOptions } from 'fuse.js';
import { logger, type HookSet } from '@leyyo/core';
import {
  SearchBase,
  SearchQueryError,
  SearchSetup,
  SearchUnavailableError,
  searchMatcher,
  type SearchDocument,
  type SearchErrorClass,
  type SearchIndexShape,
  type SearchPage,
  type SearchQuery,
  type SearchSettings,
  type SearchHook,
} from '@leyyo/search';
import { SearchFuseConfig, type SearchFuseOptions } from './config/fuse.config.ts';

/** The keys of the options of Fuse.js that the options of the engine set. */
const OWN_KEYS = [
  'threshold',
  'distance',
  'location',
  'ignoreLocation',
  'isCaseSensitive',
  'ignoreDiacritics',
  'minMatchCharLength',
] as const;

/** The options of Fuse.js. */
type FuseOptions = IFuseOptions<SearchDocument>;

/**
 * The library's own options of `.native(...)`: the options of Fuse.js that no value carries (the
 * tokenizer, `tokenMatch`, a sort function, `useExtendedSearch`, ...). The keys, the score and
 * `getFn` belong to the driver; the options of `SearchFuseOptions` are the options'.
 */
export type SearchFuseNative = Omit<
  FuseOptions,
  'keys' | 'includeScore' | 'getFn' | (typeof OWN_KEYS)[number]
>;

/** The setup of `SearchFuse`: `.configure(...)`, `.native(...)` with the options of Fuse.js, `.attach()`. */
export class SearchFuseSetup extends SearchSetup<
  SearchFuse,
  SearchFuseOptions,
  SearchFuseOptions,
  SearchFuseNative
> {}

const log = logger.named('leyyo.search.SearchFuse');

/** An index of the Fuse.js engine: its shape, its documents and the Fuse instance over them. */
export interface FuseSearchIndex {
  /** The fields of the index. */
  shape: SearchIndexShape;
  /** The documents, by id, dates as epoch milliseconds. */
  readonly documents: Map<string, SearchDocument>;
  /** The Fuse instance over the documents, its keys the `text` fields. */
  fuse: Fuse<SearchDocument>;
}

/** The indexes of a Fuse.js engine, by name; the `native` of `SearchFuse`. */
export type FuseSearchData = Map<string, FuseSearchIndex>;

/** The `threshold` of an index with typos: about one letter in five may be off. */
const TYPO_THRESHOLD = 0.2;

/**
 * The defaults of the driver: token search with every word of the query required somewhere in
 * the `text` fields, each word compared to each word of the document, wherever it stands, with
 * about one typo in five letters.
 */
const DEFAULTS: FuseOptions = {
  useTokenSearch: true,
  tokenMatch: 'all',
  ignoreLocation: true,
  threshold: 0.2,
};

/**
 * Fuse.js in the process: `SearchFuse.create().configure({}).attach()` takes the options,
 * `.configure(SEARCH_FUSE_CONFIG)` reads `SEARCH_FUSE_*`. Every index keeps its documents in the
 * process with a Fuse instance over their `text` fields. A query matches the documents that have
 * every word of it, each word fuzzily: a word of the document that starts with it, contains it or
 * is a few letters off. The best matches come first; the conditions, the sort and the page run
 * over the matches in the process. Its documents are gone when it closes.
 */
export class SearchFuse extends SearchBase<FuseSearchData, SearchFuseOptions> {
  /** Counts facets in the process (`searchMatcher`). */
  override readonly hasFacets: boolean = true;
  /** Keeps its records in the process, like its documents. */
  protected override readonly keepsRecordsInProcess: boolean = true;
  /** Gives each text field its weight as the `weight` of its Fuse key. */
  override readonly hasFieldWeights: boolean = true;
  /** Searches the synonyms of every word of a query too. */
  override readonly hasSynonyms: boolean = true;
  /** Sets `threshold`: 0.2 with typos (about one letter in five), 0 without (exact letters). */
  override readonly hasTypoSettings: boolean = true;
  private readonly _library: SearchFuseNative;
  private _fuse: FuseOptions = DEFAULTS;
  /** The class of Fuse.js, loaded on the first open. */
  private _fuseClass: typeof Fuse | undefined;

  /** The setup of a Fuse.js engine. */
  static create(name?: string): SearchFuseSetup {
    return new SearchFuseSetup(
      name,
      (settings, n, library, hooks) => new SearchFuse(n, settings, library, hooks),
      SearchFuseConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SearchSettings<SearchFuseOptions, SearchFuseOptions>,
    library: SearchFuseNative | undefined,
    hooks: HookSet<SearchHook> | undefined,
  ) {
    super('fuse', name, settings, library, hooks);
    this._library = library ?? {};
  }

  /**
   * Loads Fuse.js (an application whose engine never opens never loads it) and takes its options:
   * the defaults, `.native(...)`, then the options.
   */
  protected async open(): Promise<FuseSearchData> {
    this._fuseClass ??= (await import('fuse.js')).default;
    const options = this.resolved();
    const own: FuseOptions = {};
    for (const key of OWN_KEYS) {
      const value = options[key];
      if (value === undefined) {
        continue;
      }
      if ((this._library as FuseOptions)[key] !== undefined) {
        log.warn('an option of .native(...) is overridden by the options', {
          option: key,
          engine: this.name,
        });
      }
      Object.assign(own, { [key]: value });
    }
    this._fuse = { ...DEFAULTS, ...this._library, ...own };
    return new Map<string, FuseSearchIndex>();
  }

  protected shut(native: FuseSearchData): Promise<void> {
    native.clear();
    return Promise.resolve();
  }

  protected check(): Promise<void> {
    return Promise.resolve();
  }

  protected existsIndex(native: FuseSearchData, index: string): Promise<boolean> {
    return Promise.resolve(native.has(index));
  }

  protected makeIndex(
    native: FuseSearchData,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    native.set(index, { shape, documents: new Map(), fuse: this._newFuse(shape, []) });
    return Promise.resolve();
  }

  protected updateIndex(
    native: FuseSearchData,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    const entry = this._indexOf(native, index, 'ensure-index');
    const isSame = this._keyOf(entry.shape) === this._keyOf(shape);
    entry.shape = shape;
    if (!isSame) {
      entry.fuse = this._newFuse(shape, [...entry.documents.values()]);
    }
    return Promise.resolve();
  }

  protected removeIndex(native: FuseSearchData, index: string): Promise<void> {
    native.delete(index);
    return Promise.resolve();
  }

  protected upsertDocuments(
    native: FuseSearchData,
    index: string,
    documents: readonly SearchDocument[],
  ): Promise<void> {
    const entry = this._indexOf(native, index, 'upsert');
    const known = new Set(documents.filter((d) => entry.documents.has(d.id)).map((d) => d.id));
    if (known.size > 0) {
      entry.fuse.remove((d) => known.has(d.id));
    }
    for (const document of documents) {
      const stored = structuredClone(document);
      entry.documents.set(stored.id, stored);
      entry.fuse.add(stored);
    }
    return Promise.resolve();
  }

  protected fetchDocuments(
    native: FuseSearchData,
    index: string,
    ids: readonly string[],
  ): Promise<SearchDocument[]> {
    const { documents } = this._indexOf(native, index, 'get');
    return Promise.resolve(ids.flatMap((i) => documents.get(i) ?? []));
  }

  protected deleteDocuments(
    native: FuseSearchData,
    index: string,
    ids: readonly string[],
  ): Promise<void> {
    const entry = this._indexOf(native, index, 'delete');
    const known = new Set(ids.filter((i) => entry.documents.delete(i)));
    if (known.size > 0) {
      entry.fuse.remove((d) => known.has(d.id));
    }
    return Promise.resolve();
  }

  protected countDocuments(native: FuseSearchData, index: string): Promise<number> {
    return Promise.resolve(this._indexOf(native, index, 'count').documents.size);
  }

  protected searchDocuments(
    native: FuseSearchData,
    index: string,
    query: SearchQuery,
  ): Promise<SearchPage> {
    const { documents, fuse, shape } = this._indexOf(native, index, 'search');
    const words = searchMatcher.words(query.query);
    if (query.query === '' || words.length === 0) {
      return Promise.resolve(searchMatcher.page(documents.values(), query));
    }
    if (fuse.getIndex().keys.length === 0) {
      return Promise.resolve({ items: [], total: 0 });
    }
    const scores = words.some((w) => shape.synonyms.some((g) => g.includes(w)))
      ? this._synonymScores(fuse, shape, words)
      : this._scores(fuse, query.query);
    const found = [...scores.keys()].flatMap((i) => documents.get(i) ?? []);
    return Promise.resolve(searchMatcher.page(found, query, scores));
  }

  /** The scores of a query by id, higher first: Fuse scores 0 for a perfect match and 1 for none. */
  private _scores(fuse: Fuse<SearchDocument>, text: string): Map<string, number> {
    return new Map(fuse.search(text).map(({ item, score }) => [item.id, 1 - (score ?? 0)]));
  }

  /**
   * The scores of a query with synonyms: one search per word and synonym, a word matched by the
   * best of them, a document kept only when it matches every word, its score their sum.
   */
  private _synonymScores(
    fuse: Fuse<SearchDocument>,
    shape: SearchIndexShape,
    words: readonly string[],
  ): Map<string, number> {
    let scores: Map<string, number> | undefined;
    for (const word of words) {
      const hits = new Map<string, number>();
      for (const term of new Set([
        word,
        ...shape.synonyms.filter((g) => g.includes(word)).flat(),
      ])) {
        for (const [id, score] of this._scores(fuse, term)) {
          hits.set(id, Math.max(hits.get(id) ?? 0, score));
        }
      }
      const next = new Map<string, number>();
      for (const [id, score] of hits) {
        const before = scores === undefined ? 0 : scores.get(id);
        if (before !== undefined) {
          next.set(id, before + score);
        }
      }
      scores = next;
    }
    return scores ?? new Map<string, number>();
  }

  protected errorClassOf(): SearchErrorClass | undefined {
    return undefined;
  }

  /**
   * A Fuse instance over documents, its keys the `text` fields of the shape with their weights,
   * its `threshold` by `typos` of the shape when given.
   */
  private _newFuse(
    shape: SearchIndexShape,
    documents: readonly SearchDocument[],
  ): Fuse<SearchDocument> {
    const FuseClass = this._fuseClass;
    if (FuseClass === undefined) {
      // Only an open engine makes indexes; Fuse.js is loaded by then.
      throw new SearchUnavailableError({
        connection: this.name,
        driver: this.tech,
        op: 'make-index',
      });
    }
    return new FuseClass<SearchDocument>(documents, {
      ...this._fuse,
      ...(shape.typos === undefined ? {} : { threshold: shape.typos ? TYPO_THRESHOLD : 0 }),
      keys: this._textFieldsOf(shape).map((name) => ({
        name,
        weight: shape.fields[name]?.weight ?? 1,
      })),
      includeScore: true,
    });
  }

  /** What a Fuse instance is built from (the text fields, their weights, typos), as a text. */
  private _keyOf(shape: SearchIndexShape): string {
    return [
      String(shape.typos),
      ...this._textFieldsOf(shape).map((n) => `${n}:${String(shape.fields[n]?.weight)}`),
    ].join('\n');
  }

  /** The names of the `text` fields of a shape, sorted. */
  private _textFieldsOf(shape: SearchIndexShape): string[] {
    return Object.entries(shape.fields)
      .filter(([, f]) => f.type === 'text')
      .map(([name]) => name)
      .sort();
  }

  /**
   * The index of the name.
   * @throws {SearchQueryError} when it does not exist.
   */
  private _indexOf(native: FuseSearchData, index: string, op: string): FuseSearchIndex {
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
}
