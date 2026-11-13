import { Index, type IndexOptions } from 'flexsearch';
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
import { SearchFlexConfig, type SearchFlexOptions } from './config/flex.config.ts';

/** The keys of FlexSearch's options that the options of the engine set. */
const OWN_KEYS = ['preset', 'tokenize', 'resolution', 'rtl'] as const;

/**
 * The library's own options of `.native(...)`: the options of FlexSearch's `Index` that no value
 * carries (`encoder`, `context`, `score`). The fields, the ids and the storage belong to Leyyo;
 * the preset, the tokenizer, the resolution and the direction are the options'.
 */
export type SearchFlexNative = Pick<IndexOptions, 'context' | 'encoder' | 'score'>;

/** The setup of `SearchFlex`: `.configure(...)`, `.native(...)` with FlexSearch's options, `.attach()`. */
export class SearchFlexSetup extends SearchSetup<
  SearchFlex,
  SearchFlexOptions,
  SearchFlexOptions,
  SearchFlexNative
> {}

const log = logger.named('leyyo.search.flex');

/** An index of the FlexSearch engine: its shape, its documents and the FlexSearch index. */
export interface FlexSearchIndex {
  /** The fields of the index. */
  shape: SearchIndexShape;
  /** The documents, by id, dates as epoch milliseconds. */
  readonly documents: Map<string, SearchDocument>;
  /** The FlexSearch index over the `text` fields of the documents, one entry per document. */
  index: Index;
}

/** The indexes of a FlexSearch engine, by name; the `native` of `SearchFlex`. */
export type FlexSearchData = Map<string, FlexSearchIndex>;

/**
 * FlexSearch in the process: `SearchFlex.create().configure({}).attach()` takes the options,
 * `.configure(SEARCH_FLEX_CONFIG)` reads `SEARCH_FLEX_*`. Every index keeps its documents in the
 * process with a FlexSearch `Index` over their `text` fields; a query matches the documents that
 * have every word of it, each word also as the start of a longer one (`tokenize: 'forward'`), in
 * FlexSearch's order of relevance. The conditions, the sort and the page run over the matches in
 * the process. Its documents are gone when it closes.
 */
export class SearchFlex extends SearchBase<FlexSearchData, SearchFlexOptions> {
  /** Counts facets in the process (`searchMatcher`). */
  override readonly hasFacets: boolean = true;
  private readonly _library: SearchFlexNative;
  private _index: IndexOptions | undefined;

  /** The setup of a FlexSearch engine. */
  static create(name?: string): SearchFlexSetup {
    return new SearchFlexSetup(
      name,
      (settings, n, library, hooks) => new SearchFlex(n, settings, library, hooks),
      SearchFlexConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SearchSettings<SearchFlexOptions, SearchFlexOptions>,
    library: SearchFlexNative | undefined,
    hooks: HookSet<SearchHook> | undefined,
  ) {
    super('flex', name, settings, library, hooks);
    this._library = library ?? {};
  }

  /** Takes the options of FlexSearch's `Index`: the defaults, `.native(...)`, then the options. */
  protected open(): Promise<FlexSearchData> {
    const options = this.resolved();
    const own: IndexOptions = {};
    for (const key of OWN_KEYS) {
      const value = options[key];
      if (value === undefined) {
        continue;
      }
      if ((this._library as IndexOptions)[key] !== undefined) {
        log.warn(`${key} of .native(...) is overridden by the options`, { engine: this.name });
      }
      Object.assign(own, { [key]: value });
    }
    this._index = { tokenize: 'forward', ...this._library, ...own };
    return Promise.resolve(new Map<string, FlexSearchIndex>());
  }

  protected shut(native: FlexSearchData): Promise<void> {
    for (const entry of native.values()) {
      entry.index.clear();
    }
    native.clear();
    return Promise.resolve();
  }

  protected check(): Promise<void> {
    return Promise.resolve();
  }

  protected existsIndex(native: FlexSearchData, index: string): Promise<boolean> {
    return Promise.resolve(native.has(index));
  }

  protected makeIndex(
    native: FlexSearchData,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    native.set(index, { shape, documents: new Map(), index: this._newIndex() });
    return Promise.resolve();
  }

  protected updateIndex(
    native: FlexSearchData,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    const entry = this._indexOf(native, index, 'ensure-index');
    const isSame =
      this._textFieldsOf(entry.shape).join('\n') === this._textFieldsOf(shape).join('\n');
    entry.shape = shape;
    if (!isSame) {
      entry.index.clear();
      entry.index = this._newIndex();
      for (const document of entry.documents.values()) {
        this._add(entry, document);
      }
    }
    return Promise.resolve();
  }

  protected removeIndex(native: FlexSearchData, index: string): Promise<void> {
    native.get(index)?.index.clear();
    native.delete(index);
    return Promise.resolve();
  }

  protected upsertDocuments(
    native: FlexSearchData,
    index: string,
    documents: readonly SearchDocument[],
  ): Promise<void> {
    const entry = this._indexOf(native, index, 'upsert');
    for (const document of documents) {
      if (entry.documents.has(document.id)) {
        entry.index.remove(document.id);
      }
      const stored = structuredClone(document);
      entry.documents.set(stored.id, stored);
      this._add(entry, stored);
    }
    return Promise.resolve();
  }

  protected fetchDocuments(
    native: FlexSearchData,
    index: string,
    ids: readonly string[],
  ): Promise<SearchDocument[]> {
    const { documents } = this._indexOf(native, index, 'get');
    return Promise.resolve(ids.flatMap((i) => documents.get(i) ?? []));
  }

  protected deleteDocuments(
    native: FlexSearchData,
    index: string,
    ids: readonly string[],
  ): Promise<void> {
    const entry = this._indexOf(native, index, 'delete');
    for (const id of ids) {
      if (entry.documents.delete(id)) {
        entry.index.remove(id);
      }
    }
    return Promise.resolve();
  }

  protected countDocuments(native: FlexSearchData, index: string): Promise<number> {
    return Promise.resolve(this._indexOf(native, index, 'count').documents.size);
  }

  protected searchDocuments(
    native: FlexSearchData,
    index: string,
    query: SearchQuery,
  ): Promise<SearchPage> {
    const { documents, index: flex } = this._indexOf(native, index, 'search');
    if (query.query === '' || searchMatcher.words(query.query).length === 0) {
      return Promise.resolve(searchMatcher.page(documents.values(), query));
    }
    if (documents.size === 0) {
      return Promise.resolve({ items: [], total: 0 });
    }
    const ids = flex.search(query.query, { limit: documents.size });
    const scores = new Map<string, number>();
    const found: SearchDocument[] = [];
    ids.forEach((i, position) => {
      const document = documents.get(String(i));
      if (document !== undefined) {
        scores.set(document.id, ids.length - position);
        found.push(document);
      }
    });
    return Promise.resolve(searchMatcher.page(found, query, scores));
  }

  protected errorClassOf(): SearchErrorClass | undefined {
    return undefined;
  }

  /** A FlexSearch index with the options taken at open. */
  private _newIndex(): Index {
    return new Index(this._index);
  }

  /** Adds the texts of a document to the FlexSearch index, when it has any. */
  private _add(entry: FlexSearchIndex, document: SearchDocument): void {
    const texts: string[] = [];
    for (const name of this._textFieldsOf(entry.shape)) {
      const value = document[name];
      if (Array.isArray(value)) {
        texts.push(...value.map(String));
      } else if (typeof value === 'string') {
        texts.push(value);
      }
    }
    if (texts.length > 0) {
      entry.index.add(document.id, texts.join('\n'));
    }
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
  private _indexOf(native: FlexSearchData, index: string, op: string): FlexSearchIndex {
    const found = native.get(index);
    if (found === undefined) {
      throw new SearchQueryError({ engine: this.name, op, index, reason: 'no-index' });
    }
    return found;
  }
}
