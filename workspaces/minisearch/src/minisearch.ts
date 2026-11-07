import MiniSearch, { type Options, type SearchOptions } from 'minisearch';
import {
  SearchEngine,
  SearchQueryError,
  SearchSetup,
  searchMatcher,
  type SearchDocument,
  type SearchErrorClass,
  type SearchIndexShape,
  type SearchPage,
  type SearchQuery,
  type SearchSetupOptions,
} from '@leyyo/search';

/** The record MiniSearch indexes: the id and the texts of the `text` fields, arrays joined. */
type TextRecord = Record<string, string>;

/**
 * The options of MiniSearch that `.minisearch(...)` passes through: how texts are cut into words
 * and normalized (`tokenize`, `processTerm`), how matches are scored and the defaults of a search
 * (`searchOptions`: `fuzzy`, `prefix`, `boost`, ...). The fields, the id and the stored fields
 * belong to Leyyo, and so does `combineWith` (always `AND`).
 */
export type MiniSearchIndexOptions = Omit<
  Options<TextRecord>,
  'fields' | 'idField' | 'storeFields' | 'extractField'
>;

/** Options a MiniSearch setup collects, by setup method. */
export interface MiniSearchSetupOptions extends SearchSetupOptions {
  readonly minisearch?: MiniSearchIndexOptions;
}

/** The setup of `MiniSearchEngine`: `.search(...)`, `.minisearch({ processTerm })`, `.attach()`. */
export class MiniSearchSetup extends SearchSetup<MiniSearchEngine, MiniSearchSetupOptions> {
  /**
   * The options of MiniSearch, passed through; required, `{}` for the defaults (every word
   * required, the last also as a prefix, no fuzzy matching).
   */
  minisearch(options: MiniSearchIndexOptions): this {
    return this.set('minisearch', options);
  }
}

/** An index of the MiniSearch engine: its shape, its documents and the MiniSearch instance. */
export interface MiniSearchIndex {
  /** The fields of the index. */
  shape: SearchIndexShape;
  /** The documents, by id, dates as epoch milliseconds. */
  readonly documents: Map<string, SearchDocument>;
  /** The MiniSearch instance over the `text` fields of the documents, its ids the Leyyo ids. */
  index: MiniSearch<TextRecord>;
}

/** The indexes of a MiniSearch engine, by name; the `native` of `MiniSearchEngine`. */
export type MiniSearchData = Map<string, MiniSearchIndex>;

/**
 * MiniSearch in the process: `MiniSearchEngine.create('docs').minisearch({}).attach()`. Every
 * index keeps its documents in the process with a MiniSearch instance over their `text` fields.
 * A query matches the documents that have every word of it in any `text` field, the last word
 * also as the start of a longer one; the best BM25+ scores first. The conditions, the sort and
 * the page run over the matches in the process. Its documents are gone when it closes.
 */
export class MiniSearchEngine extends SearchEngine<MiniSearchData> {
  private readonly _options: MiniSearchIndexOptions;

  /** The setup of a MiniSearch engine. */
  static create(name?: string): MiniSearchSetup {
    return new MiniSearchSetup(name, (o, n) => new MiniSearchEngine(n, o), ['minisearch']);
  }

  protected constructor(name: string | undefined, options: Readonly<MiniSearchSetupOptions>) {
    super('minisearch', name, options.search?.timeoutMs);
    // attach() checks that .minisearch(...) was called.
    this._options = options.minisearch ?? {};
  }

  protected open(): Promise<MiniSearchData> {
    return Promise.resolve(new Map<string, MiniSearchIndex>());
  }

  protected shut(native: MiniSearchData): Promise<void> {
    for (const entry of native.values()) {
      entry.index.removeAll();
    }
    native.clear();
    return Promise.resolve();
  }

  protected check(): Promise<void> {
    return Promise.resolve();
  }

  protected existsIndex(native: MiniSearchData, index: string): Promise<boolean> {
    return Promise.resolve(native.has(index));
  }

  protected makeIndex(
    native: MiniSearchData,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    native.set(index, { shape, documents: new Map(), index: this._newIndex(shape) });
    return Promise.resolve();
  }

  protected updateIndex(
    native: MiniSearchData,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    const entry = this._indexOf(native, index, 'ensure-index');
    const isSame =
      this._textFieldsOf(entry.shape).join('\n') === this._textFieldsOf(shape).join('\n');
    entry.shape = shape;
    if (!isSame) {
      entry.index = this._newIndex(shape);
      entry.index.addAll([...entry.documents.values()].map((d) => this._recordOf(shape, d)));
    }
    return Promise.resolve();
  }

  protected removeIndex(native: MiniSearchData, index: string): Promise<void> {
    native.delete(index);
    return Promise.resolve();
  }

  protected upsertDocuments(
    native: MiniSearchData,
    index: string,
    documents: readonly SearchDocument[],
  ): Promise<void> {
    const entry = this._indexOf(native, index, 'upsert');
    for (const document of documents) {
      if (entry.documents.has(document.id)) {
        // discard needs only the id; the space is vacuumed in the background (autoVacuum).
        entry.index.discard(document.id);
      }
      const stored = structuredClone(document);
      entry.documents.set(stored.id, stored);
      entry.index.add(this._recordOf(entry.shape, stored));
    }
    return Promise.resolve();
  }

  protected fetchDocuments(
    native: MiniSearchData,
    index: string,
    ids: readonly string[],
  ): Promise<SearchDocument[]> {
    const { documents } = this._indexOf(native, index, 'get');
    return Promise.resolve(ids.flatMap((i) => documents.get(i) ?? []));
  }

  protected deleteDocuments(
    native: MiniSearchData,
    index: string,
    ids: readonly string[],
  ): Promise<void> {
    const entry = this._indexOf(native, index, 'delete');
    for (const id of ids) {
      if (entry.documents.delete(id)) {
        entry.index.discard(id);
      }
    }
    return Promise.resolve();
  }

  protected countDocuments(native: MiniSearchData, index: string): Promise<number> {
    return Promise.resolve(this._indexOf(native, index, 'count').documents.size);
  }

  protected searchDocuments(
    native: MiniSearchData,
    index: string,
    query: SearchQuery,
  ): Promise<SearchPage> {
    const { documents, index: mini, shape } = this._indexOf(native, index, 'search');
    if (searchMatcher.words(query.query).length === 0) {
      return Promise.resolve(searchMatcher.page(documents.values(), query));
    }
    if (this._textFieldsOf(shape).length === 0) {
      return Promise.resolve({ items: [], total: 0 });
    }
    const scores = new Map<string, number>();
    const found: SearchDocument[] = [];
    for (const { id, score } of mini.search(query.query, this._searchOptions())) {
      const document = documents.get(String(id));
      if (document !== undefined) {
        scores.set(document.id, score);
        found.push(document);
      }
    }
    return Promise.resolve(searchMatcher.page(found, query, scores));
  }

  protected errorClassOf(): SearchErrorClass | undefined {
    return undefined;
  }

  /** The options of a search: the defaults of the driver, those of the setup, always `AND`. */
  private _searchOptions(): SearchOptions {
    const given = this._options.searchOptions ?? {};
    return {
      prefix: (_term, position, terms) => position === terms.length - 1,
      fuzzy: false,
      ...given,
      combineWith: 'AND',
    };
  }

  /** A MiniSearch instance over the `text` fields of a shape, with the options of the setup. */
  private _newIndex(shape: SearchIndexShape): MiniSearch<TextRecord> {
    return new MiniSearch<TextRecord>({
      ...this._options,
      fields: this._textFieldsOf(shape),
      idField: 'id',
      storeFields: [],
    });
  }

  /** The record MiniSearch indexes for a document: its id and its texts, array items joined. */
  private _recordOf(shape: SearchIndexShape, document: SearchDocument): TextRecord {
    const record: TextRecord = { id: document.id };
    for (const name of this._textFieldsOf(shape)) {
      const value = document[name];
      if (Array.isArray(value)) {
        record[name] = value.map(String).join('\n');
      } else if (typeof value === 'string') {
        record[name] = value;
      }
    }
    return record;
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
  private _indexOf(native: MiniSearchData, index: string, op: string): MiniSearchIndex {
    const found = native.get(index);
    if (found === undefined) {
      throw new SearchQueryError({ engine: this.name, op, index, reason: 'no-index' });
    }
    return found;
  }
}
