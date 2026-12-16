import type * as OramaModule from '@orama/orama';
import type { AnyOrama, SearchParamsFullText } from '@orama/orama';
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
import { SearchOramaConfig, type SearchOramaOptions } from './config/orama.config.ts';

/** The arguments of Orama's `create`. */
type CreateArguments = Parameters<typeof OramaModule.create>[0];

/**
 * The library's own options of `.native(...)`: the options of Orama that no value carries, how
 * texts are cut into words (`components.tokenizer` with its stemming and stop words), plugins, and
 * how matches are scored (`boost`, `relevance`). The schema, the ids, the sort and the conditions
 * belong to the driver; `language` and `tolerance` are the options'.
 */
export interface SearchOramaNative
  extends
    Partial<Pick<CreateArguments, 'components' | 'plugins'>>,
    Partial<Pick<SearchParamsFullText<AnyOrama>, 'boost' | 'relevance'>> {}

/** The setup of `SearchOrama`: `.configure(...)`, `.native(...)` with the options of Orama, `.attach()`. */
export class SearchOramaSetup extends SearchSetup<
  SearchOrama,
  SearchOramaOptions,
  SearchOramaOptions,
  SearchOramaNative
> {}

/** The keys of Orama's options that the options of the engine set. */
const OWN_KEYS = ['language', 'tolerance'] as const;

const log = logger.named('leyyo.search.SearchOrama');

/** The edits a word of a query may be away when typos are on: none below 5 letters, 2 from 9. */
const typoEdits = (word: string): number => (word.length < 5 ? 0 : word.length < 9 ? 1 : 2);

/** An index of the Orama engine: its shape, its documents and the Orama database. */
export interface OramaSearchIndex {
  /** The fields of the index. */
  shape: SearchIndexShape;
  /** The documents, by id, dates as epoch milliseconds. */
  readonly documents: Map<string, SearchDocument>;
  /** The Orama database over the `text` fields of the documents, its ids the Leyyo ids. */
  db: AnyOrama;
}

/** The indexes of an Orama engine, by name; the `native` of `SearchOrama`. */
export type OramaSearchData = Map<string, OramaSearchIndex>;

/**
 * Orama in the process: `SearchOrama.create().configure({}).attach()` takes the options,
 * `.configure(SEARCH_ORAMA_CONFIG)` reads `SEARCH_ORAMA_*`. Every index keeps its documents in the
 * process with an Orama database whose schema is their `text` fields. A query matches the
 * documents that have every word of it, each word also as the start of a longer one, in any
 * `text` field; the best BM25 scores first. The conditions, the sort and the page run over the
 * matches in the process. Its documents are gone when it closes.
 */
export class SearchOrama extends SearchBase<OramaSearchData, SearchOramaOptions> {
  /** Counts facets in the process (`searchMatcher`). */
  override readonly hasFacets: boolean = true;
  /** Keeps its records in the process, like its documents. */
  protected override readonly keepsRecordsInProcess: boolean = true;
  /** The tokenizer of an index stems in one language; one language per index. */
  override readonly hasFieldLanguages: boolean = false;
  /** Boosts the text fields by their weight (`boost` of a search). */
  override readonly hasFieldWeights: boolean = true;
  /** Searches the synonyms of every word of a query too. */
  override readonly hasSynonyms: boolean = true;
  /** Sets `tolerance` per word (1 edit from 5 letters, 2 from 9) or to 0. */
  override readonly hasTypoSettings: boolean = true;
  private readonly _library: SearchOramaNative;
  /** Orama, loaded on the first open. */
  private _orama: typeof OramaModule | undefined;

  /** The setup of an Orama engine. */
  static create(name?: string): SearchOramaSetup {
    return new SearchOramaSetup(
      name,
      (settings, n, library, hooks) => new SearchOrama(n, settings, library, hooks),
      SearchOramaConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SearchSettings<SearchOramaOptions, SearchOramaOptions>,
    library: SearchOramaNative | undefined,
    hooks: HookSet<SearchHook> | undefined,
  ) {
    super('orama', name, settings, library, hooks);
    this._library = library ?? {};
  }

  /** English only: the one stemmer Orama bundles; the others need `@orama/stemmers`. */
  override get languages(): readonly SearchLanguage[] {
    return ['en'];
  }

  /** Checks the options: a language Orama does not know stops the start here, not at an index. */
  protected async open(): Promise<OramaSearchData> {
    // Loaded on the first open: an application whose engine never opens never loads it.
    this._orama ??= await import('@orama/orama');
    const options = this.resolved();
    for (const key of OWN_KEYS) {
      if (
        options[key] !== undefined &&
        (this._library as Record<string, unknown>)[key] !== undefined
      ) {
        log.warn('an option of .native(...) is overridden by the options', {
          option: key,
          engine: this.name,
        });
      }
    }
    this._newDb({ fields: {}, synonyms: [] });
    return new Map<string, OramaSearchIndex>();
  }

  protected shut(native: OramaSearchData): Promise<void> {
    native.clear();
    return Promise.resolve();
  }

  protected check(): Promise<void> {
    return Promise.resolve();
  }

  protected existsIndex(native: OramaSearchData, index: string): Promise<boolean> {
    return Promise.resolve(native.has(index));
  }

  protected makeIndex(
    native: OramaSearchData,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    native.set(index, { shape, documents: new Map(), db: this._newDb(shape) });
    return Promise.resolve();
  }

  protected async updateIndex(
    native: OramaSearchData,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    const entry = this._indexOf(native, index, 'ensure-index');
    const isSame = this._schemaKeyOf(entry.shape) === this._schemaKeyOf(shape);
    entry.shape = shape;
    if (!isSame) {
      entry.db = this._newDb(shape);
      for (const document of entry.documents.values()) {
        await this._add(entry, document);
      }
    }
  }

  protected removeIndex(native: OramaSearchData, index: string): Promise<void> {
    native.delete(index);
    return Promise.resolve();
  }

  protected async upsertDocuments(
    native: OramaSearchData,
    index: string,
    documents: readonly SearchDocument[],
  ): Promise<void> {
    const entry = this._indexOf(native, index, 'upsert');
    for (const document of documents) {
      if (entry.documents.has(document.id)) {
        await this._loaded().remove(entry.db, document.id);
      }
      const stored = structuredClone(document);
      entry.documents.set(stored.id, stored);
      await this._add(entry, stored);
    }
  }

  protected fetchDocuments(
    native: OramaSearchData,
    index: string,
    ids: readonly string[],
  ): Promise<SearchDocument[]> {
    const { documents } = this._indexOf(native, index, 'get');
    return Promise.resolve(ids.flatMap((i) => documents.get(i) ?? []));
  }

  protected async deleteDocuments(
    native: OramaSearchData,
    index: string,
    ids: readonly string[],
  ): Promise<void> {
    const entry = this._indexOf(native, index, 'delete');
    for (const id of ids) {
      if (entry.documents.delete(id)) {
        await this._loaded().remove(entry.db, id);
      }
    }
  }

  protected countDocuments(native: OramaSearchData, index: string): Promise<number> {
    return Promise.resolve(this._indexOf(native, index, 'count').documents.size);
  }

  protected async searchDocuments(
    native: OramaSearchData,
    index: string,
    query: SearchQuery,
  ): Promise<SearchPage> {
    const { documents, db, shape } = this._indexOf(native, index, 'search');
    // The words Orama's tokenizer keeps; a stop word drops out of the query.
    const words = searchMatcher
      .words(query.query)
      .filter((w) => db.tokenizer.tokenize(w, undefined, undefined, false).length > 0);
    if (words.length === 0) {
      return searchMatcher.page(documents.values(), query);
    }
    const properties = this._textFieldsOf(shape);
    if (properties.length === 0 || documents.size === 0) {
      return { items: [], total: 0 };
    }
    // One search per word: a document must match each of them (Orama's own `threshold: 0`
    // counts matched words per field, so it misses words spread over several fields).
    const { relevance } = this._library;
    const boost = this._boostOf(shape);
    let scores: Map<string, number> | undefined;
    for (const word of words) {
      // A word matches through itself or one of its synonyms, scored by the best of them.
      const hits = new Map<string, number>();
      for (const term of new Set([
        word,
        ...shape.synonyms.filter((g) => g.includes(word)).flat(),
      ])) {
        const result = await this._loaded().search(db, {
          term,
          properties,
          threshold: 1,
          limit: documents.size,
          tolerance: this._toleranceOf(shape, term),
          ...(boost === undefined ? {} : { boost }),
          ...(relevance === undefined ? {} : { relevance }),
        });
        for (const hit of result.hits) {
          hits.set(hit.id, Math.max(hits.get(hit.id) ?? 0, hit.score));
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
      if (scores.size === 0) {
        return { items: [], total: 0 };
      }
    }
    const found = [...(scores?.keys() ?? [])].flatMap((i) => documents.get(i) ?? []);
    return searchMatcher.page(found, query, scores);
  }

  protected errorClassOf(): SearchErrorClass | undefined {
    return undefined;
  }

  /** The boosts of a search: those of `.native(...)`, the weights of the text fields over them. */
  private _boostOf(shape: SearchIndexShape): Record<string, number> | undefined {
    const boost: Record<string, number> = {};
    for (const [name, given] of Object.entries(this._library.boost ?? {})) {
      if (given !== undefined) {
        boost[name] = given;
      }
    }
    for (const [name, field] of Object.entries(shape.fields)) {
      if (field.type === 'text' && field.weight !== 1) {
        boost[name] = field.weight;
      }
    }
    return Object.keys(boost).length === 0 ? undefined : boost;
  }

  /** The edits a word may be away: by `typos` of the index, else the option `tolerance`. */
  private _toleranceOf(shape: SearchIndexShape, word: string): number {
    if (shape.typos === undefined) {
      return this.resolved().tolerance ?? 0;
    }
    return shape.typos ? typoEdits(word) : 0;
  }

  /** The language of the text fields of a shape (one per index), if any. */
  private _indexLanguageOf(shape: SearchIndexShape): SearchLanguage | undefined {
    return Object.values(shape.fields).find((f) => f.language !== undefined)?.language;
  }

  /**
   * An Orama database over the `text` fields of a shape, with the options of the setup; an index
   * in English gets Orama's tokenizer with its English stemmer, over the tokenizer and the
   * language of the setup.
   */
  private _newDb(shape: SearchIndexShape): AnyOrama {
    const schema: Record<string, 'string' | 'string[]'> = {};
    for (const [name, field] of Object.entries(shape.fields)) {
      if (field.type === 'text') {
        schema[name] = field.isArray ? 'string[]' : 'string';
      }
    }
    const { plugins } = this._library;
    const isEnglish = this._indexLanguageOf(shape) === 'en';
    const language = isEnglish ? undefined : this.resolved().language;
    const components = isEnglish
      ? { ...this._library.components, tokenizer: { language: 'english', stemming: true } }
      : this._library.components;
    return this._loaded().create({
      schema,
      sort: { enabled: false },
      ...(language === undefined ? {} : { language }),
      ...(components === undefined ? {} : { components }),
      ...(plugins === undefined ? {} : { plugins }),
    });
  }

  /**
   * Orama, loaded when the engine opened.
   * @throws {SearchUnavailableError} before the engine opened.
   */
  private _loaded(): typeof OramaModule {
    if (this._orama === undefined) {
      // Only an open engine indexes and searches; Orama is loaded by then.
      throw new SearchUnavailableError({ connection: this.name, driver: this.tech, op: 'search' });
    }
    return this._orama;
  }

  /** Adds the id and the texts of a document to the Orama database. */
  private async _add(entry: OramaSearchIndex, document: SearchDocument): Promise<void> {
    const record: Record<string, string | readonly string[]> = { id: document.id };
    for (const name of this._textFieldsOf(entry.shape)) {
      const value = document[name];
      if (typeof value === 'string' || Array.isArray(value)) {
        record[name] = Array.isArray(value) ? value.map(String) : value;
      }
    }
    await this._loaded().insert(entry.db, record);
  }

  /** The names of the `text` fields of a shape, sorted. */
  private _textFieldsOf(shape: SearchIndexShape): string[] {
    return Object.entries(shape.fields)
      .filter(([, f]) => f.type === 'text')
      .map(([name]) => name)
      .sort();
  }

  /** The Orama schema of a shape as a text, to tell whether it changed. */
  private _schemaKeyOf(shape: SearchIndexShape): string {
    return this._textFieldsOf(shape)
      .map(
        (name) =>
          `${name}:${String(shape.fields[name]?.isArray)}:${String(shape.fields[name]?.language)}`,
      )
      .join('\n');
  }

  /**
   * The index of the name.
   * @throws {SearchQueryError} when it does not exist.
   */
  private _indexOf(native: OramaSearchData, index: string, op: string): OramaSearchIndex {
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
