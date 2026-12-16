import type MiniSearch from 'minisearch';
import type { Options, Query, SearchOptions as MiniOptions } from 'minisearch';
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
import {
  SearchMinisearchConfig,
  type SearchMinisearchOptions,
} from './config/minisearch.config.ts';

/** The record MiniSearch indexes: the id and the texts of the `text` fields, arrays joined. */
type TextRecord = Record<string, string>;

/** The keys of MiniSearch's search options that the options of the engine set. */
const OWN_KEYS = ['fuzzy', 'maxFuzzy', 'prefix'] as const;

/** The edits a word of a query may be away when typos are on: none below 5 letters, 2 from 9. */
const typoEdits = (term: string): number => (term.length < 5 ? 0 : term.length < 9 ? 1 : 2);

/**
 * The library's own options of `.native(...)`: the options of MiniSearch that no value carries,
 * how texts are cut into words and normalized (`tokenize`, `processTerm`), `autoVacuum`, and the
 * defaults of a search (`searchOptions`: `boost`, `weights`, ...). The fields, the id and the
 * stored fields belong to the driver, and so does `combineWith` (always `AND`); `fuzzy`,
 * `maxFuzzy` and `prefix` are the options'.
 */
export type SearchMinisearchNative = Omit<
  Options<TextRecord>,
  'fields' | 'idField' | 'storeFields' | 'extractField' | 'searchOptions'
> & {
  /** The defaults of a search, but those the options set. */
  readonly searchOptions?: Omit<MiniOptions, (typeof OWN_KEYS)[number]>;
};

/**
 * The setup of `SearchMinisearch`: `.configure(...)`, `.native(...)` with the options of
 * MiniSearch, `.attach()`.
 */
export class SearchMinisearchSetup extends SearchSetup<
  SearchMinisearch,
  SearchMinisearchOptions,
  SearchMinisearchOptions,
  SearchMinisearchNative
> {}

const log = logger.named('leyyo.search.SearchMinisearch');

/** An index of the MiniSearch engine: its shape, its documents and the MiniSearch instance. */
export interface MiniSearchIndex {
  /** The fields of the index. */
  shape: SearchIndexShape;
  /** The documents, by id, dates as epoch milliseconds. */
  readonly documents: Map<string, SearchDocument>;
  /** The MiniSearch instance over the `text` fields of the documents, its ids the Leyyo ids. */
  index: MiniSearch<TextRecord>;
}

/** The indexes of a MiniSearch engine, by name; the `native` of `SearchMinisearch`. */
export type MiniSearchData = Map<string, MiniSearchIndex>;

/**
 * MiniSearch in the process: `SearchMinisearch.create().configure({}).attach()` takes the
 * options, `.configure(SEARCH_MINISEARCH_CONFIG)` reads `SEARCH_MINISEARCH_*`. Every index keeps
 * its documents in the process with a MiniSearch instance over their `text` fields. A query
 * matches the documents that have every word of it in any `text` field, the last word also as the
 * start of a longer one; the best BM25+ scores first. The conditions, the sort and the page run
 * over the matches in the process. Its documents are gone when it closes.
 */
export class SearchMinisearch extends SearchBase<MiniSearchData, SearchMinisearchOptions> {
  /** Counts facets in the process (`searchMatcher`). */
  override readonly hasFacets: boolean = true;
  /** Keeps its records in the process, like its documents. */
  protected override readonly keepsRecordsInProcess: boolean = true;
  /** Boosts the text fields by their weight (`boost` of a search). */
  override readonly hasFieldWeights: boolean = true;
  /** Searches the synonyms of every word of a query too (a query tree of `OR` groups). */
  override readonly hasSynonyms: boolean = true;
  /** Turns `fuzzy` on (1 edit from 5 letters, 2 from 9) or off. */
  override readonly hasTypoSettings: boolean = true;
  private readonly _library: SearchMinisearchNative;
  private _search: MiniOptions = {};
  /** The class of MiniSearch, loaded on the first open. */
  private _miniClass: typeof MiniSearch | undefined;

  /** The setup of a MiniSearch engine. */
  static create(name?: string): SearchMinisearchSetup {
    return new SearchMinisearchSetup(
      name,
      (settings, n, library, hooks) => new SearchMinisearch(n, settings, library, hooks),
      SearchMinisearchConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SearchSettings<SearchMinisearchOptions, SearchMinisearchOptions>,
    library: SearchMinisearchNative | undefined,
    hooks: HookSet<SearchHook> | undefined,
  ) {
    super('minisearch', name, settings, library, hooks);
    this._library = library ?? {};
  }

  /**
   * Takes the options of a search: the defaults of the driver, `.native(...)`, the options, always
   * `AND`.
   */
  protected async open(): Promise<MiniSearchData> {
    // Loaded on the first open: an application whose engine never opens never loads it.
    this._miniClass ??= (await import('minisearch')).default;
    const options = this.resolved();
    const given: MiniOptions = this._library.searchOptions ?? {};
    const own: MiniOptions = {};
    for (const key of OWN_KEYS) {
      const value = options[key];
      if (value === undefined) {
        continue;
      }
      if (given[key] !== undefined) {
        log.warn('an option of .native(...) is overridden by the options', {
          option: `searchOptions.${key}`,
          engine: this.name,
        });
      }
      Object.assign(own, { [key]: value });
    }
    this._search = {
      prefix: (_term, position, terms) => position === terms.length - 1,
      fuzzy: false,
      ...given,
      ...own,
      combineWith: 'AND',
    };
    return new Map<string, MiniSearchIndex>();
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
    const options = this._optionsOf(shape);
    const asked: Query =
      shape.synonyms.length === 0 ? query.query : this._treeOf(shape, query.query, options);
    for (const { id, score } of mini.search(asked, options)) {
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

  /** The options of a search in an index: the weights as `boost`, `fuzzy` from `typos`. */
  private _optionsOf(shape: SearchIndexShape): MiniOptions {
    const boost: Record<string, number> = { ...this._search.boost };
    for (const [name, field] of Object.entries(shape.fields)) {
      if (field.type === 'text' && field.weight !== 1) {
        boost[name] = field.weight;
      }
    }
    return {
      ...this._search,
      boost,
      ...(shape.typos === undefined ? {} : { fuzzy: shape.typos ? typoEdits : false }),
    };
  }

  /**
   * The query as a tree: every word an `OR` group of itself and its synonyms, the groups joined
   * with `AND`; each word keeps the prefix and fuzzy of its place in the whole query.
   */
  private _treeOf(shape: SearchIndexShape, text: string, options: MiniOptions): Query {
    const MiniSearch = this._loaded();
    const tokenize: (text: string) => string[] =
      this._library.tokenize ?? (MiniSearch.getDefault('tokenize') as (text: string) => string[]);
    const processTerm: (term: string) => string | string[] | null | undefined | false =
      this._library.processTerm ??
      (MiniSearch.getDefault('processTerm') as (term: string) => string);
    const terms = tokenize(text)
      .flatMap((t) => processTerm(t))
      .filter((t): t is string => typeof t === 'string' && t.length > 0);
    const { prefix, fuzzy } = options;
    return {
      combineWith: 'AND',
      queries: terms.map((term, i) => ({
        combineWith: 'OR',
        queries: [...new Set([term, ...shape.synonyms.filter((g) => g.includes(term)).flat()])],
        prefix: typeof prefix === 'function' ? prefix(term, i, terms) : prefix === true,
        fuzzy: typeof fuzzy === 'function' ? fuzzy(term, i, terms) : (fuzzy ?? false),
      })),
    };
  }

  /** A MiniSearch instance over the `text` fields of a shape, with the options of `.native(...)`. */
  private _newIndex(shape: SearchIndexShape): MiniSearch<TextRecord> {
    const MiniSearch = this._loaded();
    return new MiniSearch<TextRecord>({
      ...this._library,
      fields: this._textFieldsOf(shape),
      idField: 'id',
      storeFields: [],
    });
  }

  /**
   * The class of MiniSearch, loaded when the engine opened.
   * @throws {SearchUnavailableError} before the engine opened.
   */
  private _loaded(): typeof MiniSearch {
    if (this._miniClass === undefined) {
      // Only an open engine indexes and searches; MiniSearch is loaded by then.
      throw new SearchUnavailableError({ connection: this.name, driver: this.tech, op: 'search' });
    }
    return this._miniClass;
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
