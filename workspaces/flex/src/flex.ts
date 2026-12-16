import type * as FlexSearchModule from 'flexsearch';
import type { EncoderOptions, Index, IndexOptions } from 'flexsearch';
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
  type SearchLanguage,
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

const log = logger.named('leyyo.search.SearchFlex');

/** The languages of the packs FlexSearch bundles: a stemmer, stop words and contractions each. */
const PACK_LANGUAGES: readonly SearchLanguage[] = ['en', 'de', 'fr'];

/** What the engine uses of FlexSearch, loaded when it opens. */
interface FlexLibrary {
  readonly Charset: typeof FlexSearchModule.Charset;
  readonly Encoder: typeof FlexSearchModule.Encoder;
  readonly Index: typeof FlexSearchModule.Index;
  /** The bundled language packs, by language. */
  readonly packs: Readonly<Partial<Record<SearchLanguage, EncoderOptions>>>;
}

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
  /** Keeps its records in the process, like its documents. */
  protected override readonly keepsRecordsInProcess: boolean = true;
  /** One FlexSearch index holds every text field of a document, so one language per index. */
  override readonly hasFieldLanguages: boolean = false;
  /** Searches the synonyms of every word of a query too. */
  override readonly hasSynonyms: boolean = true;
  private readonly _library: SearchFlexNative;
  private _index: IndexOptions | undefined;
  /** FlexSearch, loaded on the first open. */
  private _flex: FlexLibrary | undefined;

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

  /** The languages of FlexSearch's bundled language packs. */
  override get languages(): readonly SearchLanguage[] {
    return PACK_LANGUAGES;
  }

  /**
   * Loads FlexSearch (an application whose engine never opens never loads it) and takes the
   * options of its `Index`: the defaults, `.native(...)`, then the options.
   */
  protected async open(): Promise<FlexSearchData> {
    this._flex ??= await this._load();
    const options = this.resolved();
    const own: IndexOptions = {};
    for (const key of OWN_KEYS) {
      const value = options[key];
      if (value === undefined) {
        continue;
      }
      if ((this._library as IndexOptions)[key] !== undefined) {
        log.warn('an option of .native(...) is overridden by the options', {
          option: key,
          engine: this.name,
        });
      }
      Object.assign(own, { [key]: value });
    }
    this._index = { tokenize: 'forward', ...this._library, ...own };
    return new Map<string, FlexSearchIndex>();
  }

  /** FlexSearch and its language packs. */
  private async _load(): Promise<FlexLibrary> {
    const [{ Charset, Encoder, Index }, english, german, french] = await Promise.all([
      import('flexsearch'),
      import('flexsearch/lang/en'),
      import('flexsearch/lang/de'),
      import('flexsearch/lang/fr'),
    ]);
    return {
      Charset,
      Encoder,
      Index,
      packs: { en: english.default, de: german.default, fr: french.default },
    };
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
    native.set(index, { shape, documents: new Map(), index: this._newIndex(shape) });
    return Promise.resolve();
  }

  protected updateIndex(
    native: FlexSearchData,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    const entry = this._indexOf(native, index, 'ensure-index');
    const isSame = this._keyOf(entry.shape) === this._keyOf(shape);
    entry.shape = shape;
    if (!isSame) {
      entry.index.clear();
      entry.index = this._newIndex(shape);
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
    const { documents, index: flex, shape } = this._indexOf(native, index, 'search');
    const words = searchMatcher.words(query.query);
    if (query.query === '' || words.length === 0) {
      return Promise.resolve(searchMatcher.page(documents.values(), query));
    }
    if (documents.size === 0) {
      return Promise.resolve({ items: [], total: 0 });
    }
    const scores = words.some((w) => shape.synonyms.some((g) => g.includes(w)))
      ? this._synonymScores(flex, shape, words, documents.size)
      : this._scores(flex, query.query, documents.size);
    const found = [...scores.keys()].flatMap((i) => documents.get(i) ?? []);
    return Promise.resolve(searchMatcher.page(found, query, scores));
  }

  /** The ids a query finds with their scores, higher first: FlexSearch's order of relevance. */
  private _scores(flex: Index, text: string, limit: number): Map<string, number> {
    const ids = flex.search(text, { limit });
    return new Map(ids.map((i, position) => [String(i), ids.length - position]));
  }

  /**
   * The scores of a query with synonyms: one search per word and synonym, a word matched by the
   * best of them, a document kept only when it matches every word, its score their sum.
   */
  private _synonymScores(
    flex: Index,
    shape: SearchIndexShape,
    words: readonly string[],
    limit: number,
  ): Map<string, number> {
    let scores: Map<string, number> | undefined;
    for (const word of words) {
      const hits = new Map<string, number>();
      for (const term of new Set([
        word,
        ...shape.synonyms.filter((g) => g.includes(word)).flat(),
      ])) {
        for (const [id, score] of this._scores(flex, term, limit)) {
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
   * A FlexSearch index with the options taken at open; an index with a language gets an encoder
   * of FlexSearch's language pack in place of the `encoder` of `.native(...)`.
   */
  private _newIndex(shape: SearchIndexShape): Index {
    const flex = this._flex;
    if (flex === undefined) {
      // Only an open engine makes indexes; FlexSearch is loaded by then.
      throw new SearchUnavailableError({
        connection: this.name,
        driver: this.tech,
        op: 'make-index',
      });
    }
    const { Charset, Encoder, Index } = flex;
    const language = this._indexLanguageOf(shape);
    const pack = language === undefined ? undefined : flex.packs[language];
    return new Index(
      pack === undefined
        ? this._index
        : { ...this._index, encoder: new Encoder(Charset.Default).assign(pack) },
    );
  }

  /** The language of the text fields of a shape (one per index), if any. */
  private _indexLanguageOf(shape: SearchIndexShape): SearchLanguage | undefined {
    return Object.values(shape.fields).find((f) => f.language !== undefined)?.language;
  }

  /** What a FlexSearch index is built from (the text fields, the language), as a text. */
  private _keyOf(shape: SearchIndexShape): string {
    return [String(this._indexLanguageOf(shape)), ...this._textFieldsOf(shape)].join('\n');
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
