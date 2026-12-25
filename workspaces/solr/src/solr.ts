import { BaseError, logger, type HookSet } from '@leyyo/core';
import {
  HttpClient,
  HttpClientNetworkError,
  HttpClientTimeoutError,
  type BasicAuthProvider,
  type BasicCredentials,
  type HttpResponse,
  type TokenProvider,
} from '@leyyo/http';
import {
  SEARCH_FACET_VALUES,
  SearchBase,
  type SearchClause,
  type SearchDocument,
  SearchEngineError,
  type SearchErrorClass,
  type SearchField,
  type SearchFieldType,
  type SearchHook,
  type SearchIndexShape,
  type SearchLanguage,
  SearchLanguageItems,
  searchMatcher,
  type SearchPage,
  type SearchQuery,
  type SearchScalar,
  type SearchSettings,
  SearchSetup,
  SearchTimeoutError,
  SearchUnavailableError,
  type SearchWrite,
} from '@leyyo/search';
import { SearchSolrConfig, type SearchSolrOptions } from './config/solr.config.ts';

/**
 * The options of `.native(...)`: what the environment cannot carry. The `username`, `password` and
 * `token` of the options win over the credentials given here.
 */
export interface SearchSolrNative {
  /** Gives the bearer token of every request, read late; or `basicAuth`. */
  readonly tokenProvider?: TokenProvider | undefined;
  /** The user and password of Basic auth, or a function that gives them; or `tokenProvider`. */
  readonly basicAuth?: BasicCredentials | BasicAuthProvider | undefined;
  /** Headers of every request; never `Authorization`. */
  readonly headers?: Readonly<Record<string, string>> | undefined;
}

/** The setup of `SearchSolr`: `.configure(...)`, `.native(...)`, `.attach()`. */
export class SearchSolrSetup extends SearchSetup<
  SearchSolr,
  SearchSolrOptions,
  SearchSolrOptions,
  SearchSolrNative
> {}

const log = logger.named('leyyo.search.SearchSolr');

/** The documents part of an answer of Solr. */
interface SolrDocuments {
  readonly response?: {
    readonly numFound?: number;
    readonly docs?: readonly Readonly<Record<string, unknown>>[];
  };
  /** The JSON facets: per facet its buckets. */
  readonly facets?: Readonly<
    Record<
      string,
      { readonly buckets?: readonly { readonly val: unknown; readonly count: number }[] }
    >
  >;
}

/** A field of the Schema API. */
interface SolrField {
  readonly name: string;
  readonly type: string;
  readonly [option: string]: unknown;
}

/** The stored field that keeps the document as written, JSON text. */
const SOURCE = '_src';
/** The unique key of the `_default` configset. */
const ID = 'id';
/** The field types of the Schema API, by the type of a field. */
const FIELD_TYPES: Readonly<Record<SearchFieldType, string>> = {
  text: 'text_general',
  keyword: 'string',
  number: 'pdouble',
  boolean: 'boolean',
  date: 'plong',
};
/** How many ids one real-time get takes. */
const GET_BATCH = 200;
/** A text chunk of a query worth searching: it has a letter or a digit. */
const WORDY = /[\p{L}\p{N}]/u;
/** JSON in both directions. */
const JSON_HEADERS = { Accept: 'application/json' };
/** The collection of the records (`getRecord`, `setRecordIf`): documents `{ id, value }`. */
const RECORDS = 'leyyo_search_records';
/** The stored, not indexed field of a record's value. */
const RECORD_VALUE: SolrField = {
  name: 'value',
  type: 'string',
  indexed: false,
  stored: true,
  docValues: false,
};
/** The characters the XML writer of Solr escapes, by their entity. */
const XML_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/**
 * A record as the realtime get reads it: its value and its `_version_`, kept as the digits Solr
 * sent: a version is a 64-bit number, past the integers a JavaScript number keeps exactly.
 */
interface SolrRecord {
  readonly value: string;
  readonly version: string;
}

/**
 * Apache Solr in SolrCloud mode, through the `HttpClient` of `@leyyo/http`:
 * `SearchSolr.create().configure(SEARCH_SOLR_CONFIG).attach()` reads `SEARCH_SOLR_*`,
 * `.configure({ url })` takes the options. The application attaches an http-client provider
 * (`@leyyo/http-axios`). An index is a collection of one shard and one replica on a copy of the
 * `_default` configset, with the field guessing turned off: the declared fields are added with the
 * Schema API (indexed, not stored), and the document as written is kept in the stored field `_src`
 * and given back from there. Writes end with a soft commit, so they are visible to searches when
 * they return.
 */
export class SearchSolr extends SearchBase<HttpClient, SearchSolrOptions> {
  override readonly hasFacets: boolean = true;
  /** Boosts the text fields by their weight in the query (`title:"harbor"^3`). */
  override readonly hasFieldWeights: boolean = true;
  /** Searches the synonyms of a word of a query too (expanded in the query). */
  override readonly hasSynonyms: boolean = true;
  /** Fuzzy terms (`word~1`, `word~2`) besides the exact words, or none. */
  override readonly hasTypoSettings: boolean = true;
  private readonly _library: SearchSolrNative;
  /** The preparation of the records' collection per client, shared by the calls that need it. */
  private readonly _recordsPrepared = new WeakMap<HttpClient, Promise<void>>();

  /** The setup of a Solr engine. */
  static create(name?: string): SearchSolrSetup {
    return new SearchSolrSetup(
      name,
      (settings, n, library, hooks) => new SearchSolr(n, settings, library, hooks),
      SearchSolrConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SearchSettings<SearchSolrOptions, SearchSolrOptions>,
    library: SearchSolrNative | undefined,
    hooks: HookSet<SearchHook> | undefined,
  ) {
    super('solr', name, settings, library, hooks);
    this._library = library ?? {};
  }

  /** The language field types of the `_default` configset (`text_en`, `text_tr`, ...). */
  override get languages(): readonly SearchLanguage[] {
    return SearchLanguageItems;
  }

  /** Creates the client; the credentials of the options win over those of `.native(...)`. */
  protected async open(): Promise<HttpClient> {
    const { url, username, password, token, timeoutMs, insecure } = this.resolved();
    const { headers } = this._library;
    let { tokenProvider, basicAuth } = this._library;
    if (token !== undefined || username !== undefined) {
      if (tokenProvider !== undefined || basicAuth !== undefined) {
        log.warn('the credentials of .native(...) are overridden by the options', {
          engine: this.name,
        });
      }
      tokenProvider = token === undefined ? undefined : () => token;
      basicAuth =
        token !== undefined || username === undefined
          ? undefined
          : { user: username, password: password ?? '' };
    }
    const client = new HttpClient({
      name: 'solr',
      baseUrl: url,
      // A third party: no correlation id, no baggage, credentials only when they are given.
      shouldSendCorrelationId: false,
      shouldPropagate: false,
      shouldSendToken: tokenProvider !== undefined || basicAuth !== undefined,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(tokenProvider === undefined ? {} : { tokenProvider }),
      ...(basicAuth === undefined ? {} : { basicAuth }),
      ...(headers === undefined ? {} : { headers }),
      // The client reports itself to the transport policy (common-1660): off loopback an
      // `http://` url is refused unless the engine has an exception.
      ...(insecure === undefined ? {} : { insecure }),
    });
    await this.check(client);
    return client;
  }

  protected shut(): Promise<void> {
    // The client holds no connection of its own.
    return Promise.resolve();
  }

  protected async check(native: HttpClient): Promise<void> {
    await native.get('admin/info/health', { ...this._signal(), headers: JSON_HEADERS });
  }

  protected async existsIndex(native: HttpClient, index: string): Promise<boolean> {
    const response = await this._collections(native, 'has-index', { action: 'LIST' });
    const { collections } = response.body as { collections?: readonly string[] };
    return (collections ?? []).includes(index);
  }

  protected async makeIndex(
    native: HttpClient,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    // Without a configset name Solr copies `_default` to `{index}.AUTOCREATED`, so the schema of
    // the collection is its own; dropping the collection drops the copy. Undeclared fields are
    // never sent; the core property turns the field guessing of `_default` off, so one sent anyway
    // fails instead of being typed by a guess.
    await this._collections(native, 'ensure-index', {
      action: 'CREATE',
      name: index,
      numShards: 1,
      replicationFactor: 1,
      waitForFinalState: true,
      'property.update.autoCreateFields': false,
    });
    await this._addFields(native, index, this._fieldsOf(shape));
  }

  protected async updateIndex(
    native: HttpClient,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    const response = await native.get<{ fields?: readonly SolrField[] }>(`${index}/schema/fields`, {
      ...this._signal(),
      headers: JSON_HEADERS,
    });
    const known = new Map((response.body.fields ?? []).map((f) => [f.name, f.type]));
    for (const [name, field] of Object.entries(shape.fields)) {
      const kept = known.get(name);
      // A field type of the application (no `text_*` of the configset) is its own choice.
      if (
        field.type === 'text' &&
        kept?.startsWith('text_') === true &&
        kept !== this._fieldOf(name, field).type
      ) {
        this.warnKeptLanguage(index, name, field.language, kept);
      }
    }
    await this._addFields(
      native,
      index,
      this._fieldsOf(shape).filter((f) => !known.has(f.name)),
    );
  }

  protected async removeIndex(native: HttpClient, index: string): Promise<void> {
    await this._collections(native, 'drop-index', { action: 'DELETE', name: index });
  }

  protected async upsertDocuments(
    native: HttpClient,
    index: string,
    documents: readonly SearchDocument[],
    shape: SearchIndexShape,
    write: SearchWrite,
  ): Promise<void> {
    const docs = documents.map((d) => {
      const doc: Record<string, unknown> = { [ID]: d.id, [SOURCE]: JSON.stringify(d) };
      for (const name of Object.keys(shape.fields)) {
        const value = d[name];
        if (value !== undefined && value !== null) {
          doc[name] = value;
        }
      }
      return doc;
    });
    await native.post(`${index}/update`, docs, {
      ...this._signal(),
      headers: JSON_HEADERS,
      query: this._commitOf(write),
    });
  }

  protected async fetchDocuments(
    native: HttpClient,
    index: string,
    ids: readonly string[],
  ): Promise<SearchDocument[]> {
    const found: SearchDocument[] = [];
    for (let start = 0; start < ids.length; start += GET_BATCH) {
      // Ids are letters, digits, - and _: never the `,` that separates them.
      const part = ids.slice(start, start + GET_BATCH);
      const response = await native.get<SolrDocuments>(`${index}/get`, {
        ...this._signal(),
        headers: JSON_HEADERS,
        query: { ids: part.join(','), fl: SOURCE },
      });
      found.push(...this._documentsOf(response.body));
    }
    return found;
  }

  protected async deleteDocuments(
    native: HttpClient,
    index: string,
    ids: readonly string[],
    write: SearchWrite,
  ): Promise<void> {
    await native.post(
      `${index}/update`,
      { delete: ids },
      { ...this._signal(), headers: JSON_HEADERS, query: this._commitOf(write) },
    );
  }

  /**
   * The commit of a write: a soft commit before the answer, so it is visible at once, or within a
   * second when the caller does not wait.
   */
  private _commitOf(write: SearchWrite): Record<string, string | boolean> {
    return write.isWaiting ? { commit: true, softCommit: true } : { commitWithin: '1000' };
  }

  protected async countDocuments(native: HttpClient, index: string): Promise<number> {
    const response = await native.get<SolrDocuments>(`${index}/select`, {
      ...this._signal(),
      headers: JSON_HEADERS,
      query: { q: '*:*', rows: 0 },
    });
    return response.body.response?.numFound ?? 0;
  }

  protected async searchDocuments(
    native: HttpClient,
    index: string,
    query: SearchQuery,
  ): Promise<SearchPage> {
    const response = await native.post<SolrDocuments>(
      `${index}/query`,
      {
        query: this._textQueryOf(query),
        filter: query.where.map((f) =>
          this.foldFilter(f, {
            leaf: (c) => this._filterOf(c),
            and: (parts) => `(${parts.join(' AND ')})`,
            or: (parts) => `(${parts.join(' OR ')})`,
          }),
        ),
        sort:
          query.orderBy.length === 0
            ? `score desc, ${ID} asc`
            : query.orderBy.map((o) => `${o.name} ${o.direction}`).join(', '),
        offset: query.offset,
        limit: query.limit,
        fields: SOURCE,
        ...(query.facets.length === 0
          ? {}
          : {
              facet: Object.fromEntries(
                query.facets.map((f) => [
                  f,
                  { type: 'terms', field: f, limit: SEARCH_FACET_VALUES, mincount: 1 },
                ]),
              ),
            }),
      },
      { ...this._signal(), headers: JSON_HEADERS },
    );
    const facets = response.body.facets;
    return {
      items: this._documentsOf(response.body),
      total: response.body.response?.numFound ?? 0,
      ...(query.facets.length === 0
        ? {}
        : {
            facets: Object.fromEntries(
              query.facets.map((f) => [
                f,
                Object.fromEntries(
                  (facets?.[f]?.buckets ?? []).map((b) => [String(b.val), b.count]),
                ),
              ]),
            ),
          }),
    };
  }

  /**
   * Creates the collection of the records when it is missing, like an index (one shard, one
   * replica, no field guessing), with `value` a stored string that is not indexed (a record is only
   * read by its id). The calls of one client share one preparation; another process that made the
   * collection or the field at the same time is no failure.
   */
  protected override prepareRecords(native: HttpClient): Promise<void> {
    let prepared = this._recordsPrepared.get(native);
    if (prepared === undefined) {
      prepared = this._prepareRecordsOnce(native);
      prepared.catch(() => {
        this._recordsPrepared.delete(native);
      });
      this._recordsPrepared.set(native, prepared);
    }
    return prepared;
  }

  /** The value of a record, read by a realtime get, so it sees the latest write without a commit. */
  protected override async readRecord(
    native: HttpClient,
    key: string,
  ): Promise<string | undefined> {
    return (await this._recordOf(native, key))?.value;
  }

  /**
   * Writes a record only while it holds `expected`. Atomic through the optimistic concurrency of
   * Solr: a new record is added with `_version_: -1`, which fails with 409 when the id exists (another
   * process made it first); a change names the `_version_` it read, and a removal deletes the id
   * with that `_version_`, which fail with 409 when another write came in between. A failed
   * condition is `false`.
   */
  protected override async writeRecordIf(
    native: HttpClient,
    key: string,
    expected: string | undefined,
    next: string | undefined,
  ): Promise<boolean> {
    const current = await this._recordOf(native, key);
    if (current?.value !== expected) {
      return false;
    }
    if (current === undefined && next === undefined) {
      return true;
    }
    try {
      if (next === undefined) {
        // The version as a request parameter: a JSON body cannot carry a 64-bit number exactly.
        await native.post(
          `${RECORDS}/update`,
          { delete: { id: key } },
          {
            ...this._signal(),
            headers: JSON_HEADERS,
            query: { _version_: current?.version ?? '' },
          },
        );
      } else {
        // Solr reads a `_version_` given as text as the number: the digits stay exact.
        await native.post(
          `${RECORDS}/update`,
          [{ [ID]: key, [RECORD_VALUE.name]: next, _version_: current?.version ?? -1 }],
          { ...this._signal(), headers: JSON_HEADERS },
        );
      }
      return true;
    } catch (e) {
      if (e instanceof BaseError && e.params['status'] === 409) {
        return false;
      }
      throw e;
    }
  }

  protected errorClassOf(e: unknown): SearchErrorClass | undefined {
    if (e instanceof HttpClientTimeoutError) {
      return SearchTimeoutError;
    }
    if (e instanceof HttpClientNetworkError) {
      return SearchUnavailableError;
    }
    if (!(e instanceof BaseError)) {
      return undefined;
    }
    const status = e.params['status'];
    if (typeof status !== 'number') {
      return undefined;
    }
    return this.classOfStatus(status);
  }

  /**
   * The signal of the call a request belongs to, so a call that ran out of its time closes its
   * request; none outside a call or without a limit.
   */
  private _signal(): { signal?: AbortSignal } {
    const signal = this.callSignal;
    return signal === undefined ? {} : { signal };
  }

  /**
   * A call of the Collections API.
   * @throws {SearchEngineError} when Solr answers it with a failure.
   */
  private async _collections(
    native: HttpClient,
    op: string,
    query: Readonly<Record<string, string | number | boolean>>,
  ): Promise<HttpResponse> {
    const response = await native.get('admin/collections', {
      ...this._signal(),
      headers: JSON_HEADERS,
      query,
    });
    const body = response.body as { failure?: unknown; exception?: unknown } | undefined;
    if (body?.failure !== undefined || body?.exception !== undefined) {
      throw new SearchEngineError({
        connection: this.name,
        driver: this.tech,
        op,
        action: query['action'],
      });
    }
    return response;
  }

  /**
   * Creates the collection of the records and its field when they are missing.
   * @throws {SearchEngineError} when Solr fails to make them and they are still missing.
   */
  private async _prepareRecordsOnce(native: HttpClient): Promise<void> {
    if (!(await this.existsIndex(native, RECORDS))) {
      try {
        await this._collections(native, 'prepare-records', {
          action: 'CREATE',
          name: RECORDS,
          numShards: 1,
          replicationFactor: 1,
          waitForFinalState: true,
          'property.update.autoCreateFields': false,
        });
      } catch (e) {
        if (!(await this.existsIndex(native, RECORDS))) {
          throw e;
        }
      }
    }
    const hasValue = async (): Promise<boolean> => {
      const response = await native.get<{ fields?: readonly SolrField[] }>(
        `${RECORDS}/schema/fields`,
        { ...this._signal(), headers: JSON_HEADERS },
      );
      return (response.body.fields ?? []).some((f) => f.name === RECORD_VALUE.name);
    };
    if (!(await hasValue())) {
      try {
        await this._addFields(native, RECORDS, [RECORD_VALUE]);
      } catch (e) {
        if (!(await hasValue())) {
          throw e;
        }
      }
    }
  }

  /**
   * A record with its version by a realtime get; `undefined` when there is none. Read as XML: the
   * JSON parser would round the 64-bit `_version_`, while XML keeps its digits as text.
   */
  private async _recordOf(native: HttpClient, key: string): Promise<SolrRecord | undefined> {
    const response = await native.get(`${RECORDS}/get`, {
      ...this._signal(),
      headers: { Accept: 'application/xml' },
      query: { id: key, fl: `${RECORD_VALUE.name},_version_`, wt: 'xml' },
    });
    const body = response.body;
    const xml =
      typeof body === 'string'
        ? body
        : body instanceof Uint8Array
          ? new TextDecoder().decode(body)
          : '';
    const value = /<str name="value">([^<]*)<\/str>/.exec(xml)?.[1];
    const version = /<long name="_version_">(-?\d+)<\/long>/.exec(xml)?.[1];
    return value === undefined || version === undefined
      ? undefined
      : { value: this._unescapedXml(value), version };
  }

  /** The text of an XML element with its entities resolved. */
  private _unescapedXml(text: string): string {
    return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (entity, name: string) => {
      if (name.startsWith('#x')) {
        return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
      }
      if (name.startsWith('#')) {
        return String.fromCodePoint(Number.parseInt(name.slice(1), 10));
      }
      return XML_ENTITIES[name] ?? entity;
    });
  }

  /** Adds fields with the Schema API; nothing for none. */
  private async _addFields(
    native: HttpClient,
    index: string,
    fields: readonly SolrField[],
  ): Promise<void> {
    if (fields.length > 0) {
      await native.post(
        `${index}/schema`,
        { 'add-field': fields },
        { ...this._signal(), headers: JSON_HEADERS, query: { updateTimeoutSecs: 60 } },
      );
    }
  }

  /** The fields of the Schema API of a shape, with `_src`. */
  private _fieldsOf(shape: SearchIndexShape): SolrField[] {
    const source: SolrField = {
      name: SOURCE,
      type: 'string',
      indexed: false,
      stored: true,
      docValues: false,
    };
    return [
      source,
      ...Object.entries(shape.fields).map(([name, field]) => this._fieldOf(name, field)),
    ];
  }

  /** A declared field: indexed, not stored; sortable ones with doc values, missing values last. */
  private _fieldOf(name: string, field: SearchField): SolrField {
    const isText = field.type === 'text';
    return {
      name,
      type: field.language === undefined ? FIELD_TYPES[field.type] : `text_${field.language}`,
      indexed: true,
      stored: false,
      multiValued: field.isArray,
      ...(isText ? {} : { docValues: true, sortMissingLast: true }),
    };
  }

  /** The documents of the `_src` field of an answer. */
  private _documentsOf(body: SolrDocuments): SearchDocument[] {
    return (body.response?.docs ?? []).map((d) => JSON.parse(String(d[SOURCE])) as SearchDocument);
  }

  /**
   * The main query: every chunk of the text in some `text` field (boosted by its weight), as a
   * phrase (so the analyzer splits it as it splits the documents), the last one also with its last
   * word as a prefix; a chunk of one word with synonyms as any of them; every document without a
   * text.
   */
  private _textQueryOf(query: SearchQuery): string {
    const chunks = query.query.split(/\s+/).filter((c) => WORDY.test(c));
    if (chunks.length === 0) {
      return '*:*';
    }
    const fields = Object.entries(query.shape.fields)
      .filter(([, f]) => f.type === 'text')
      .map(([name, f]) => ({ name, boost: f.weight === 1 ? '' : `^${String(f.weight)}` }));
    if (fields.length === 0) {
      // No field to match the words in.
      return `-${ID}:[* TO *]`;
    }
    const anyField = (term: string): string =>
      `(${fields.map((f) => `${f.name}:${term}${f.boost}`).join(' OR ')})`;
    const isFuzzy = query.shape.typos === true;
    const clauses = chunks.map((chunk, position) => {
      const isLast = position === chunks.length - 1;
      const alike = this._alikeOf(query.shape, chunk);
      return alike === undefined
        ? this._chunkOf(chunk, anyField, isLast, isFuzzy)
        : `(${alike.map((w) => this._chunkOf(w, anyField, isLast, isFuzzy)).join(' OR ')})`;
    });
    return clauses.join(' AND ');
  }

  /**
   * The query of one chunk: its phrase; with typos also its words as fuzzy terms; the last chunk
   * also with its last word as a prefix.
   */
  private _chunkOf(
    chunk: string,
    anyField: (term: string) => string,
    isLast: boolean,
    isFuzzy: boolean,
  ): string {
    const phrase = anyField(this._quoted(chunk));
    const words = searchMatcher.words(chunk);
    const alternatives = [phrase];
    if (isFuzzy) {
      alternatives.push(`(${words.map((w) => anyField(this._fuzzyOf(w))).join(' AND ')})`);
    }
    if (isLast) {
      const prefixed = words.map((w, at) =>
        anyField(at === words.length - 1 ? `${w}*` : this._quoted(w)),
      );
      alternatives.push(`(${prefixed.join(' AND ')})`);
    }
    return alternatives.length === 1 ? phrase : `(${alternatives.join(' OR ')})`;
  }

  /** A word as a fuzzy term: exact up to 2 letters, an edit away up to 5, two edits from 6. */
  private _fuzzyOf(word: string): string {
    const edits = word.length < 3 ? 0 : word.length < 6 ? 1 : 2;
    return edits === 0 ? this._quoted(word) : `${word}~${String(edits)}`;
  }

  /** The group of synonyms of a chunk of one word; none when it has none. */
  private _alikeOf(shape: SearchIndexShape, chunk: string): readonly string[] | undefined {
    const words = searchMatcher.words(chunk);
    const [word] = words;
    return words.length === 1 && word !== undefined
      ? shape.synonyms.find((g) => g.includes(word))
      : undefined;
  }

  /** The filter query of a clause. */
  private _filterOf(clause: SearchClause): string {
    const { name, op, values } = clause;
    const [first, second] = values;
    const value = (v: SearchScalar | undefined): string =>
      typeof v === 'boolean' ? String(v) : this._quoted(String(v));
    const any = values.map((v) => value(v)).join(' OR ');
    switch (op) {
      case 'eq':
        return `${name}:${value(first)}`;
      // A clause of exclusion alone matches nothing inside a group, so it excludes from all.
      case 'not-eq':
        return `(*:* -${name}:${value(first)})`;
      case 'gt':
        return `${name}:{${value(first)} TO *]`;
      case 'gte':
        return `${name}:[${value(first)} TO *]`;
      case 'lt':
        return `${name}:[* TO ${value(first)}}`;
      case 'lte':
        return `${name}:[* TO ${value(first)}]`;
      case 'between':
        return `${name}:[${value(first)} TO ${value(second)}]`;
      case 'in':
      case 'intersects':
        return `${name}:(${any})`;
      case 'not-in':
      case 'not-intersects':
        return `(*:* -${name}:(${any}))`;
      case 'includes':
        return `(${values.map((v) => `+${name}:${value(v)}`).join(' ')})`;
      case 'starts':
        return `${name}:${this._escaped(String(first))}*`;
      case 'contains':
        return `${name}:*${this._escaped(String(first))}*`;
      case 'matches':
        return `${name}:${String(first)
          .split(/([*?])/)
          .map((part) => (part === '*' || part === '?' ? part : this._escaped(part)))
          .join('')}`;
      case 'null':
        return `(*:* -${name}:[* TO *])`;
      case 'not-null':
        return `${name}:[* TO *]`;
    }
  }

  /** A term of the Lucene syntax with its special characters escaped, for a wildcard query. */
  private _escaped(text: string): string {
    return text.replace(/[+\-&|!(){}[\]^"~*?:\\/\s]/g, '\\$&');
  }

  /** A quoted term or phrase of the Lucene syntax. */
  private _quoted(text: string): string {
    return `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
  }
}
