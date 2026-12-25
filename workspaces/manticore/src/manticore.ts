import { type HookSet, logger, networkErrors, transportPolicy } from '@leyyo/core';
import { createHash } from 'node:crypto';
import {
  SearchBase,
  SearchEngineError,
  SearchQueryError,
  SearchQuotaError,
  SearchTimeoutError,
  SearchSetup,
  SearchUnavailableError,
  searchMatcher,
  type SearchClause,
  type SearchDocument,
  type SearchErrorClass,
  type SearchIndexShape,
  type SearchPage,
  type SearchQuery,
  type SearchScalar,
  type SearchSettings,
  type SearchValue,
  type SearchHook,
  type SearchLanguage,
  SearchFilterOpItems,
  type SearchFilterOp,
  SEARCH_FACET_VALUES,
  type SearchFacets,
} from '@leyyo/search';
import {
  manticoreLoader,
  type ManticoreApiClient,
  type ManticoreIndexApi,
  type ManticoreSearchApi,
  type ManticoreUtilsApi,
} from './library.ts';
import { SearchManticoreConfig, type SearchManticoreOptions } from './config/manticore.config.ts';

/**
 * The library's own options of `.native(...)`: the timeout of every HTTP call in milliseconds (the
 * `timeoutMs` of the options when missing, 60 000 without either) and headers of every call. The
 * address and the credentials are the options'.
 */
export interface SearchManticoreNative {
  /** The timeout of every HTTP call, in milliseconds. */
  readonly timeout?: number | undefined;
  /** Headers of every call. */
  readonly defaultHeaders?: Readonly<Record<string, string>> | undefined;
}

/**
 * The setup of `SearchManticore`: `.configure(...)`, `.native(...)` with the options of the HTTP
 * client, `.attach()`.
 */
export class SearchManticoreSetup extends SearchSetup<
  SearchManticore,
  SearchManticoreOptions,
  SearchManticoreOptions,
  SearchManticoreNative
> {}

/** The clients of `manticoresearch` on one server: the native client of the engine. */
export interface ManticoreClient {
  /** The HTTP client: the address, the timeout and the credentials. */
  readonly client: ManticoreApiClient;
  /** The SQL endpoint, which the driver uses for everything. */
  readonly utils: ManticoreUtilsApi;
  /** The document endpoints. */
  readonly index: ManticoreIndexApi;
  /** The search endpoint of the JSON API. */
  readonly search: ManticoreSearchApi;
}

/** One result of the SQL endpoint with `rawResponse`. */
interface SqlResult {
  readonly data?: readonly Readonly<Record<string, unknown>>[];
  readonly error?: string;
}

const log = logger.named('leyyo.search.SearchManticore');

/** The text operators of the filters. */
const TEXT_OPS: readonly SearchFilterOp[] = ['starts', 'contains', 'matches'];
/** The attribute that keeps the id, as the hex of its UTF-8, for exact filters and sorts. */
const KEY = '_key';
/** The attribute that keeps the document as written, JSON text. */
const SOURCE = '_src';
/** The JSON attribute that the filters and sorts read: the declared fields other than text. */
const VALUES = '_doc';
/** How many rows one statement writes or reads at most. */
const BATCH = 500;
/** The size of the rows of one write statement, in characters, before it is cut. */
const BATCH_CHARS = 4_000_000;
/** How many sort keys Manticore takes. */
const MAX_SORT_KEYS = 5;
/** The window of a search; `offset + limit` is at most 1000. */
const MAX_MATCHES = 1000;
/** Texts of an answer that mean a limit of the server. */
const QUOTA = /maxed out|too many requests|queue is full/i;
/** A positive 63-bit mask, for the numeric ids. */
const ID_MASK = (1n << 63n) - 1n;
/** The `morphology` of a table, by language. */
const MORPHOLOGIES: Readonly<Record<SearchLanguage, string>> = {
  en: 'stem_en',
  tr: 'libstemmer_tr',
  de: 'libstemmer_de',
  fr: 'libstemmer_fr',
  es: 'libstemmer_es',
  it: 'libstemmer_it',
  pt: 'libstemmer_pt',
  nl: 'libstemmer_nl',
  ru: 'stem_ru',
};
/** The infixes of a table with `typos`; they feed the dictionary that `CALL SUGGEST` reads. */
const INFIX = "min_infix_len='2'";
/** How many words of the dictionary `CALL SUGGEST` gives for a word with a typo. */
const SUGGESTIONS = 10;
/** A word of the dictionary that can stand in a `MATCH` as it is. */
const PLAIN_WORD = /^[\p{L}\p{N}]+$/u;

/**
 * A Manticore Search engine: `SearchManticore.create().configure(SEARCH_MANTICORE_CONFIG).attach()`
 * reads `SEARCH_MANTICORE_*`, `.configure({ url })` takes the options. Talks SQL over the HTTP
 * endpoint (`/sql`) of `manticoresearch`. An index is a real-time table: the `text` fields are its
 * full-text fields (indexed, prefixes from one letter), the document as written is kept in a
 * string attribute and given back from there, and the other declared fields are kept in a JSON
 * attribute that the filters and sorts read (keywords as the hex of their UTF-8, so they compare
 * exactly). Manticore's numeric id is a hash of the id. Writes are `REPLACE` statements,
 * searchable when they return.
 */
export class SearchManticore extends SearchBase<ManticoreClient, SearchManticoreOptions> {
  override readonly hasFacets: boolean = true;
  /** A GROUP BY of the JSON attribute takes an array as one value. */
  override readonly hasArrayFacets: boolean = false;
  /** `morphology` is a setting of the whole table. */
  override readonly hasFieldLanguages: boolean = false;
  /** `OPTION field_weights` of a search. */
  override readonly hasFieldWeights: boolean = true;
  /** Synonyms in the query: every word an `OR` group of itself and its synonyms. */
  override readonly hasSynonyms: boolean = true;
  /**
   * Typos through `CALL SUGGEST` on a table with `min_infix_len`: the words of the dictionary 1 edit
   * away (from 5 letters) or 2 (from 9) join a word of the query as alternatives.
   */
  override readonly hasTypoSettings: boolean = true;
  private readonly _library: SearchManticoreNative;

  /** The setup of a Manticore engine. */
  static create(name?: string): SearchManticoreSetup {
    return new SearchManticoreSetup(
      name,
      (settings, n, library, hooks) => new SearchManticore(n, settings, library, hooks),
      SearchManticoreConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SearchSettings<SearchManticoreOptions, SearchManticoreOptions>,
    library: SearchManticoreNative | undefined,
    hooks: HookSet<SearchHook> | undefined,
  ) {
    super('manticore', name, settings, library, hooks);
    this._library = library ?? {};
    // Options given in code are checked at attach; a config section when it is read.
    if ('options' in settings) {
      this._checkTransport(settings.options);
    }
  }

  /**
   * The options of the config, checked by the transport policy when they are read (at start).
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  protected override toOptions(values: SearchManticoreOptions): SearchManticoreOptions {
    this._checkTransport(values);
    return values;
  }

  /**
   * Reports the connection to the transport policy of `@leyyo/core` (common-1660): off loopback the
   * `url` is `https://`, unless the engine has an exception (`insecure`).
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  private _checkTransport(options: SearchManticoreOptions): void {
    transportPolicy.check({
      kind: 'manticore',
      name: this.name,
      address: options.url,
      tls: /^https:/i.test(options.url) ? 'verified' : 'none',
      hasCredentials: options.username !== undefined || options.token !== undefined,
      insecure: options.insecure,
      setting: 'SEARCH_MANTICORE_URL (https://), or SEARCH_MANTICORE_INSECURE_REASON',
    });
  }

  /** The stemmers of Manticore: its own for English and Russian, libstemmer for the others. */
  override get languages(): readonly SearchLanguage[] {
    return Object.keys(MORPHOLOGIES) as SearchLanguage[];
  }

  /** Creates the clients of the endpoints and checks that the server answers. */
  protected async open(): Promise<ManticoreClient> {
    const { url, username, password, token, timeoutMs } = this.resolved();
    const { timeout, defaultHeaders } = this._library;
    // Loaded on the first open: an application whose engine never opens never loads it.
    const manticoresearch = manticoreLoader.load();
    const client = new manticoresearch.ApiClient(url);
    const httpTimeoutMs = timeout ?? timeoutMs;
    if (httpTimeoutMs !== undefined) {
      client.timeout = httpTimeoutMs;
    }
    if (defaultHeaders !== undefined) {
      client.defaultHeaders = { ...client.defaultHeaders, ...defaultHeaders };
    }
    if (username !== undefined) {
      client.authentications.basicAuth.username = username;
      client.authentications.basicAuth.password = password ?? '';
    }
    if (token !== undefined) {
      client.authentications.bearerAuth.accessToken = token;
    }
    const native: ManticoreClient = {
      client,
      utils: new manticoresearch.UtilsApi(client),
      index: new manticoresearch.IndexApi(client),
      search: new manticoresearch.SearchApi(client),
    };
    await this.check(native);
    return native;
  }

  protected shut(): Promise<void> {
    // Every call is a request of its own; nothing stays open.
    return Promise.resolve();
  }

  protected async check(native: ManticoreClient): Promise<void> {
    await this._sql(native, 'ping', 'SHOW VERSION');
  }

  /**
   * Only a table with the columns of an engine is an index; another one of the same name is never
   * taken for one, nor dropped.
   */
  protected async existsIndex(native: ManticoreClient, index: string): Promise<boolean> {
    return (
      (await this._hasTable(native, 'has-index', index)) &&
      this._isOwn(await this._columnsOf(native, 'has-index', index))
    );
  }

  protected async makeIndex(
    native: ManticoreClient,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    if (await this._hasTable(native, 'ensure-index', index)) {
      // Made by another process meanwhile, or a table of the application.
      if (!this._isOwn(await this._columnsOf(native, 'ensure-index', index))) {
        throw new SearchQueryError({
          connection: this.name,
          driver: this.tech,
          op: 'ensure-index',
          index,
          reason: 'not-a-search-index',
        });
      }
      await this.updateIndex(native, index, shape);
      return;
    }
    const columns = [
      ...this._textFields(shape).map((f) => `${this._name(f)} text indexed`),
      `${KEY} string`,
      `${SOURCE} string`,
      `${VALUES} json`,
    ];
    const language = this._tableLanguageOf(shape);
    const settings = [
      "min_prefix_len='1'",
      ...(shape.typos === true ? [INFIX] : []),
      ...(language === undefined ? [] : [`morphology='${MORPHOLOGIES[language]}'`]),
    ];
    await this._sql(
      native,
      'ensure-index',
      `CREATE TABLE ${this._name(index)} (${columns.join(', ')}) ${settings.join(' ')}`,
    );
  }

  protected async updateIndex(
    native: ManticoreClient,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    // Only the full-text fields are columns; the other fields live in the JSON attribute.
    const known = await this._columnsOf(native, 'ensure-index', index);
    for (const field of this._textFields(shape)) {
      if (!known.has(field.toLowerCase())) {
        await this._sql(
          native,
          'ensure-index',
          `ALTER TABLE ${this._name(index)} ADD COLUMN ${this._name(field)} text indexed`,
        );
      }
    }
    await this._updateSettings(native, index, shape);
  }

  private async _hasTable(native: ManticoreClient, op: string, index: string): Promise<boolean> {
    // `_` is a wildcard of LIKE; the names are compared exactly here.
    const [tables] = await this._sql(native, op, `SHOW TABLES LIKE ${this._text(index)}`);
    return (tables?.data ?? []).some((r) => r['Table'] === index || r['Index'] === index);
  }

  /** The columns of a table, in lower case. */
  private async _columnsOf(
    native: ManticoreClient,
    op: string,
    index: string,
  ): Promise<ReadonlySet<string>> {
    const [described] = await this._sql(native, op, `DESCRIBE ${this._name(index)}`);
    return new Set(
      (described?.data ?? []).map((r) => {
        const field = r['Field'];
        return typeof field === 'string' ? field.toLowerCase() : '';
      }),
    );
  }

  /** Whether the columns are those of a table made by an engine. */
  private _isOwn(columns: ReadonlySet<string>): boolean {
    return [KEY, SOURCE, VALUES].every((c) => columns.has(c));
  }

  /**
   * Brings the settings of a table to the shape. Without infixes every search with typos fails, so
   * they are added; words written before are found as they are, a typo away only once written again.
   * Another language stays out: its stems would no longer find the words written before. Infixes
   * that are no longer asked for stay, for processes that still search with typos.
   */
  private async _updateSettings(
    native: ManticoreClient,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    const language = this._tableLanguageOf(shape);
    if (shape.typos !== true && language === undefined) {
      return;
    }
    const [shown] = await this._sql(
      native,
      'ensure-index',
      `SHOW TABLE ${this._name(index)} SETTINGS`,
    );
    const value = shown?.data?.[0]?.['Value'];
    const settings = typeof value === 'string' ? value : '';
    const valueOf = (name: string): string =>
      new RegExp(`^${name}\\s*=\\s*(.*)$`, 'm').exec(settings)?.[1]?.trim() ?? '';
    if (shape.typos === true && !(Number(valueOf('min_infix_len')) > 0)) {
      await this._sql(native, 'ensure-index', `ALTER TABLE ${this._name(index)} ${INFIX}`);
      const documents = await this.countDocuments(native, index);
      if (documents > 0) {
        log.warn('typos match only the documents written from now on; write the others again', {
          engine: this.name,
          index,
          documents,
        });
      }
    }
    const morphology = valueOf('morphology');
    if (language !== undefined && !morphology.split(/\s*,\s*/).includes(MORPHOLOGIES[language])) {
      log.warn('the table keeps the language it was made with; drop the index and make it again', {
        engine: this.name,
        index,
        language,
        morphology,
      });
    }
  }

  /** The one language of the text fields of a table. */
  private _tableLanguageOf(shape: SearchIndexShape): SearchLanguage | undefined {
    return Object.values(shape.fields).find((f) => f.language !== undefined)?.language;
  }

  protected async removeIndex(native: ManticoreClient, index: string): Promise<void> {
    await this._sql(native, 'drop-index', `DROP TABLE IF EXISTS ${this._name(index)}`);
  }

  protected async upsertDocuments(
    native: ManticoreClient,
    index: string,
    documents: readonly SearchDocument[],
    shape: SearchIndexShape,
  ): Promise<void> {
    const texts = this._textFields(shape);
    const columns = ['id', KEY, SOURCE, VALUES, ...texts].map((c) => this._name(c)).join(', ');
    let rows: string[] = [];
    let size = 0;
    const flush = async (): Promise<void> => {
      if (rows.length > 0) {
        const statement = `REPLACE INTO ${this._name(index)} (${columns}) VALUES ${rows.join(', ')}`;
        rows = [];
        size = 0;
        await this._sql(native, 'upsert', statement);
      }
    };
    for (const document of documents) {
      const row = `(${[
        this._numericId(document.id),
        this._text(this._hex(document.id)),
        this._text(JSON.stringify(document)),
        this._text(JSON.stringify(this._valuesOf(document, shape))),
        ...texts.map((t) => this._text(this._fullTextOf(document[t] as SearchValue | undefined))),
      ].join(', ')})`;
      if (rows.length >= BATCH || (rows.length > 0 && size + row.length > BATCH_CHARS)) {
        await flush();
      }
      rows.push(row);
      size += row.length;
    }
    await flush();
  }

  protected async fetchDocuments(
    native: ManticoreClient,
    index: string,
    ids: readonly string[],
  ): Promise<SearchDocument[]> {
    const wanted = new Set(ids);
    const found: SearchDocument[] = [];
    for (let start = 0; start < ids.length; start += BATCH) {
      const part = ids.slice(start, start + BATCH);
      const [rows] = await this._sql(
        native,
        'get',
        `SELECT ${SOURCE} FROM ${this._name(index)} WHERE id IN (${part.map((i) => this._numericId(i)).join(', ')}) ` +
          `LIMIT ${String(part.length)} OPTION max_matches=${String(Math.max(part.length, 1))}`,
      );
      // Another id of the same hash is not one of the ids.
      found.push(...this._documentsOf(rows).filter((d) => wanted.has(d.id)));
    }
    return found;
  }

  protected async deleteDocuments(
    native: ManticoreClient,
    index: string,
    ids: readonly string[],
  ): Promise<void> {
    for (let start = 0; start < ids.length; start += BATCH) {
      const part = ids.slice(start, start + BATCH);
      await this._sql(
        native,
        'delete',
        `DELETE FROM ${this._name(index)} WHERE id IN (${part.map((i) => this._numericId(i)).join(', ')})`,
      );
    }
  }

  protected async countDocuments(native: ManticoreClient, index: string): Promise<number> {
    const [counted] = await this._sql(
      native,
      'count',
      `SELECT COUNT(*) AS n FROM ${this._name(index)}`,
    );
    return Number(counted?.data?.[0]?.['n'] ?? 0);
  }

  protected async searchDocuments(
    native: ManticoreClient,
    index: string,
    query: SearchQuery,
  ): Promise<SearchPage> {
    const conditions: string[] = [];
    const words = searchMatcher.words(query.query);
    if (words.length > 0) {
      if (this._textFields(query.shape).length === 0) {
        // Nothing to match the words in; the table still has to exist.
        await this.countDocuments(native, index);
        return { items: [], total: 0 };
      }
      const match = await this._matchOf(native, index, query.shape, words);
      conditions.push(`MATCH(${this._text(match)})`);
    }
    conditions.push(
      ...query.where.map((f) =>
        this.foldFilter(f, {
          leaf: (c) => this._conditionOf(c),
          and: (parts) => `(${parts.join(' AND ')})`,
          or: (parts) => `(${parts.join(' OR ')})`,
        }),
      ),
    );
    const { columns, orderBy } = this._sortOf(query);
    const statement =
      `SELECT ${[SOURCE, ...columns].join(', ')} FROM ${this._name(index)}` +
      (conditions.length === 0 ? '' : ` WHERE ${conditions.join(' AND ')}`) +
      ` ORDER BY ${orderBy.join(', ')}` +
      ` LIMIT ${String(query.offset)}, ${String(query.limit)}` +
      ` OPTION max_matches=${String(MAX_MATCHES)}, cutoff=0${this._weightsOf(query.shape)}; SHOW META`;
    const [rows, meta] = await this._sql(native, 'search', statement);
    const total = (meta?.data ?? []).find((r) => r['Variable_name'] === 'total_found')?.['Value'];
    return {
      items: this._documentsOf(rows),
      total: Number(total ?? 0),
      ...(query.facets.length === 0
        ? {}
        : { facets: await this._facetsOf(native, index, query, conditions) }),
    };
  }

  /**
   * The full-text query of the words: each word, its synonyms and (with typos) the words of the
   * dictionary a typo away, as an `OR` group; the last word also as a prefix. Words are lowercase
   * runs of letters and digits, so no operator of the full-text syntax gets through.
   */
  private async _matchOf(
    native: ManticoreClient,
    index: string,
    shape: SearchIndexShape,
    words: readonly string[],
  ): Promise<string> {
    const last = words.length - 1;
    const terms = await Promise.all(
      words.map(async (w, position) => {
        const alternatives = new Set([w, ...shape.synonyms.filter((g) => g.includes(w)).flat()]);
        if (shape.typos === true) {
          for (const typo of await this._typosOf(native, index, w)) {
            alternatives.add(typo);
          }
        }
        const prefix = position === last ? `${w}*` : undefined;
        if (alternatives.size === 1) {
          return prefix ?? w;
        }
        return `(${[...alternatives, ...(prefix === undefined ? [] : [prefix])].join(' | ')})`;
      }),
    );
    return terms.join(' ');
  }

  /** The words of the dictionary of a table a typo away from a word (`CALL SUGGEST`). */
  private async _typosOf(native: ManticoreClient, index: string, word: string): Promise<string[]> {
    const edits = word.length < 5 ? 0 : word.length < 9 ? 1 : 2;
    if (edits === 0) {
      return [];
    }
    const [suggested] = await this._sql(
      native,
      'search',
      `CALL SUGGEST(${this._text(word)}, ${this._text(index)}, ${String(edits)} AS max_edits, ${String(SUGGESTIONS)} AS limit)`,
    );
    return (suggested?.data ?? []).flatMap((r) => {
      const suggestion = r['suggest'];
      return typeof suggestion === 'string' &&
        PLAIN_WORD.test(suggestion) &&
        Number(r['distance']) <= edits
        ? [suggestion]
        : [];
    });
  }

  /** `, field_weights=(...)` of the text fields with a weight other than 1, or nothing. */
  private _weightsOf(shape: SearchIndexShape): string {
    const weights = Object.entries(shape.fields)
      .filter(([, f]) => f.type === 'text' && f.weight !== 1)
      .map(([name, f]) => `${name}=${String(f.weight)}`);
    return weights.length === 0 ? '' : `, field_weights=(${weights.join(', ')})`;
  }

  /**
   * The counts of the facets over the matches: a GROUP BY of the JSON attribute per facet (an
   * array by each of its values), keywords decoded from their hex.
   */
  private async _facetsOf(
    native: ManticoreClient,
    index: string,
    query: SearchQuery,
    conditions: readonly string[],
  ): Promise<SearchFacets> {
    const where = conditions.length === 0 ? '' : ` WHERE ${conditions.join(' AND ')}`;
    const counted = await Promise.all(
      query.facets.map(async (f) => {
        const [rows] = await this._sql(
          native,
          'search',
          `SELECT ${VALUES}.${f} AS v, COUNT(*) AS n FROM ${this._name(index)}${where}` +
            ` GROUP BY v ORDER BY n DESC LIMIT ${String(SEARCH_FACET_VALUES)}` +
            ` OPTION max_matches=${String(MAX_MATCHES)}`,
        );
        const isKeyword = query.shape.fields[f]?.type === 'keyword';
        // A map, not an object: a value may be named `__proto__`.
        const counts = new Map<string, number>();
        for (const row of rows?.data ?? []) {
          const value = row['v'];
          if (value === undefined || value === null || value === '') {
            continue;
          }
          const text =
            typeof value === 'string' || typeof value === 'number'
              ? String(value)
              : JSON.stringify(value);
          const isBoolean = query.shape.fields[f]?.type === 'boolean';
          const key = isKeyword
            ? Buffer.from(text, 'hex').toString('utf8')
            : isBoolean
              ? String(text === '1' || text === 'true')
              : text;
          counts.set(key, Number(row['n'] ?? 0));
        }
        return [f, Object.fromEntries(counts)] as const;
      }),
    );
    return Object.fromEntries(counted);
  }

  protected errorClassOf(e: unknown): SearchErrorClass | undefined {
    if (typeof e !== 'object' || e === null) {
      return undefined;
    }
    const status = (e as { status?: unknown }).status;
    if (typeof status !== 'number') {
      // The client rejects with `{ error }` of superagent when no answer came: timed out (its
      // `timeout`) fails the call only, refused or broken (a network code) is unavailable, any
      // other one fails the call only.
      if (!('error' in e)) {
        return undefined;
      }
      const { error } = e;
      if (typeof (error as { timeout?: unknown } | null)?.timeout === 'number') {
        return SearchTimeoutError;
      }
      return networkErrors.isNetwork(error) ? SearchUnavailableError : undefined;
    }
    const body = (e as { body?: unknown }).body;
    const reason =
      typeof body === 'object' && body !== null && 'error' in body ? String(body.error) : '';
    if (status === 429 || QUOTA.test(reason)) {
      return SearchQuotaError;
    }
    // Manticore answers a statement it cannot run (an unknown table, a wrong column) with 500 and
    // the reason.
    if (status === 500 && reason !== '') {
      return SearchQueryError;
    }
    return this.classOfStatus(status);
  }

  /**
   * Runs SQL statements and gives their results.
   * @throws {SearchQueryError} when a statement of several failed.
   */
  private async _sql(native: ManticoreClient, op: string, statement: string): Promise<SqlResult[]> {
    // Through the client itself: its SqlResponse model fails on an answer of one error object.
    const { response } = await native.client.callApi(
      '/sql',
      'POST',
      {},
      { raw_response: true },
      {},
      {},
      statement,
      ['basicAuth', 'bearerAuth'],
      ['text/plain'],
      ['application/json'],
      null,
      null,
    );
    const answer = this._answerOf(op, response.text);
    const results = (Array.isArray(answer) ? answer : [answer]) as SqlResult[];
    const failed = results.find((r) => typeof r.error === 'string' && r.error !== '');
    if (failed !== undefined) {
      throw new SearchQueryError({
        connection: this.name,
        driver: this.tech,
        op,
        reason: failed.error,
      });
    }
    return results;
  }

  /**
   * The JSON of an answer of `/sql`; `[]` when it is empty.
   * @throws {SearchEngineError} for an ok answer that is no JSON (a page of a proxy, a cut body),
   * without the body, which may hold data.
   */
  private _answerOf(op: string, text: string): unknown {
    if (text === '') {
      return [];
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new SearchEngineError({
        connection: this.name,
        driver: this.tech,
        op,
        reason: 'no-json',
      });
    }
  }

  /** The names of the `text` fields of a shape. */
  private _textFields(shape: SearchIndexShape): string[] {
    return Object.entries(shape.fields)
      .filter(([, f]) => f.type === 'text')
      .map(([name]) => name);
  }

  /** The declared fields other than text, as the filters and sorts read them. */
  private _valuesOf(document: SearchDocument, shape: SearchIndexShape): Record<string, unknown> {
    const values: Record<string, unknown> = {};
    for (const [name, field] of Object.entries(shape.fields)) {
      const value = document[name];
      if (field.type === 'text' || value === undefined || value === null) {
        continue;
      }
      values[name] =
        field.type !== 'keyword'
          ? value
          : Array.isArray(value)
            ? (value as readonly string[]).map((v) => this._hex(v))
            : this._hex(value as string);
    }
    return values;
  }

  /** The text of a `text` field, its items joined for an array. */
  private _fullTextOf(value: SearchValue | null | undefined): string {
    if (value === undefined || value === null) {
      return '';
    }
    return Array.isArray(value) ? value.join('\n') : String(value);
  }

  /** The documents of the `_src` attribute of the rows. */
  private _documentsOf(rows: SqlResult | undefined): SearchDocument[] {
    return (rows?.data ?? []).map((r) => JSON.parse(String(r[SOURCE])) as SearchDocument);
  }

  /** The condition of a clause on the JSON attribute, or on the id. */
  private _conditionOf(clause: SearchClause): string {
    const { name, op, values, type } = clause;
    const column = name === 'id' ? KEY : `${VALUES}.${name}`;
    const literal = (v: SearchScalar | undefined): string =>
      typeof v === 'string'
        ? this._text(type === 'keyword' ? this._hex(v) : v)
        : typeof v === 'number'
          ? String(v)
          : v === true
            ? 'true'
            : 'false';
    const list = values.map((v) => literal(v)).join(', ');
    const [first, second] = values;
    // A document without the field meets the negations.
    const orMissing = (condition: string): string =>
      name === 'id' ? condition : `(${condition} OR ${column} IS NULL)`;
    switch (op) {
      case 'eq':
        return `${column} = ${literal(first)}`;
      case 'not-eq':
        return orMissing(`${column} != ${literal(first)}`);
      case 'gt':
        return `${column} > ${literal(first)}`;
      case 'gte':
        return `${column} >= ${literal(first)}`;
      case 'lt':
        return `${column} < ${literal(first)}`;
      case 'lte':
        return `${column} <= ${literal(first)}`;
      case 'between':
        return `(${column} >= ${literal(first)} AND ${column} <= ${literal(second)})`;
      case 'in':
      case 'intersects':
        // IN on a JSON array: any of its items.
        return `${column} IN (${list})`;
      case 'includes':
        return `(${values.map((v) => `${column} IN (${literal(v)})`).join(' AND ')})`;
      case 'not-in':
      case 'not-intersects':
        return orMissing(`${column} NOT IN (${list})`);
      // Every document has an id; a field without a value is NULL in the JSON attribute.
      case 'null':
        return name === 'id' ? '0 = 1' : `${column} IS NULL`;
      case 'not-null':
        return name === 'id' ? '1 = 1' : `${column} IS NOT NULL`;
      // Not in filterOps: keywords are kept as the hex of their UTF-8.
      case 'starts':
      case 'contains':
      case 'matches':
        return '0 = 1';
    }
  }

  /**
   * Every operator but the text ones: keywords are kept as the hex of their UTF-8 (so they compare
   * exactly), which no prefix or pattern of the text can be matched against.
   */
  override get filterOps(): readonly SearchFilterOp[] {
    return SearchFilterOpItems.filter((o) => !TEXT_OPS.includes(o));
  }

  /**
   * The extra columns and the keys of the sort. A document without the field comes last: Manticore
   * puts it first in an ascending sort, so a column `IS NULL` is sorted before it while the five
   * keys Manticore takes allow.
   */
  private _sortOf(query: SearchQuery): { columns: string[]; orderBy: string[] } {
    if (query.orderBy.length === 0) {
      return { columns: [], orderBy: ['WEIGHT() DESC', `${KEY} ASC`] };
    }
    let spare = MAX_SORT_KEYS - query.orderBy.length;
    const columns: string[] = [];
    const orderBy: string[] = [];
    query.orderBy.forEach((o, position) => {
      const direction = o.direction === 'asc' ? 'ASC' : 'DESC';
      if (o.name === 'id') {
        orderBy.push(`${KEY} ${direction}`);
        return;
      }
      const column = `${VALUES}.${o.name}`;
      if (o.direction === 'asc' && spare > 0) {
        spare -= 1;
        const missing = `_missing${String(position)}`;
        columns.push(`${column} IS NULL AS ${missing}`);
        orderBy.push(`${missing} ASC`);
      }
      orderBy.push(`${column} ${direction}`);
    });
    return { columns, orderBy };
  }

  /** Manticore's numeric id of an id: 63 bits of its SHA-256, never 0. */
  private _numericId(id: string): string {
    const hash = createHash('sha256').update(id).digest().readBigUInt64BE(0) & ID_MASK;
    return String(hash === 0n ? 1n : hash);
  }

  /**
   * The hex of the UTF-8 of a text: compared exactly by Manticore, sorted as code points.
   * @see Unicode
   */
  private _hex(text: string): string {
    return Buffer.from(text).toString('hex');
  }

  /** A string literal of SQL. */
  private _text(text: string): string {
    return `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
  }

  /** A table or column name, quoted. */
  private _name(name: string): string {
    return `\`${name}\``;
  }
}
