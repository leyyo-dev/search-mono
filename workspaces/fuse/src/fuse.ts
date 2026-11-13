import Fuse, { type IFuseOptions } from 'fuse.js';
import { logger, type HookSet } from '@leyyo/core';
import {
  SearchBase,
  SearchQueryError,
  SearchSetup,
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

const log = logger.named('leyyo.search.fuse');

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
  private readonly _library: SearchFuseNative;
  private _fuse: FuseOptions = DEFAULTS;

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

  /** Takes the options of Fuse.js: the defaults, `.native(...)`, then the options. */
  protected open(): Promise<FuseSearchData> {
    const options = this.resolved();
    const own: FuseOptions = {};
    for (const key of OWN_KEYS) {
      const value = options[key];
      if (value === undefined) {
        continue;
      }
      if ((this._library as FuseOptions)[key] !== undefined) {
        log.warn(`${key} of .native(...) is overridden by the options`, { engine: this.name });
      }
      Object.assign(own, { [key]: value });
    }
    this._fuse = { ...DEFAULTS, ...this._library, ...own };
    return Promise.resolve(new Map<string, FuseSearchIndex>());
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
    const isSame =
      this._textFieldsOf(entry.shape).join('\n') === this._textFieldsOf(shape).join('\n');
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
    const { documents, fuse } = this._indexOf(native, index, 'search');
    if (query.query === '' || searchMatcher.words(query.query).length === 0) {
      return Promise.resolve(searchMatcher.page(documents.values(), query));
    }
    if (fuse.getIndex().keys.length === 0) {
      return Promise.resolve({ items: [], total: 0 });
    }
    const scores = new Map<string, number>();
    const found: SearchDocument[] = [];
    for (const { item, score } of fuse.search(query.query)) {
      // Fuse scores 0 for a perfect match and 1 for none; the matcher wants higher first.
      scores.set(item.id, 1 - (score ?? 0));
      found.push(item);
    }
    return Promise.resolve(searchMatcher.page(found, query, scores));
  }

  protected errorClassOf(): SearchErrorClass | undefined {
    return undefined;
  }

  /** A Fuse instance over documents, its keys the `text` fields of the shape. */
  private _newFuse(
    shape: SearchIndexShape,
    documents: readonly SearchDocument[],
  ): Fuse<SearchDocument> {
    return new Fuse<SearchDocument>(documents, {
      ...this._fuse,
      keys: this._textFieldsOf(shape),
      includeScore: true,
    });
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
      throw new SearchQueryError({ engine: this.name, op, index, reason: 'no-index' });
    }
    return found;
  }
}
