import { type BaseError, type HookSet, logger, transportPolicy } from '@leyyo/core';
import type * as ElasticModule from '@elastic/elasticsearch';
import type { Client, ClientOptions, estypes } from '@elastic/elasticsearch';
import {
  SearchBase,
  type SearchDocument,
  SearchEngineError,
  type SearchErrorClass,
  type SearchHook,
  type SearchIndexShape,
  type SearchLanguage,
  SearchLanguageItems,
  searchQueryDsl,
  type SearchPage,
  type SearchQuery,
  SearchQueryError,
  type SearchSettings,
  SearchSetup,
  SearchTimeoutError,
  SearchUnavailableError,
  type SearchWrite,
} from '@leyyo/search';
import { SearchElasticConfig, type SearchElasticOptions } from './config/elastic.config.ts';

/**
 * The library's own options of `.native(...)`: TLS, the request timeout and retries,
 * headers, sniffing, the connection pool. The nodes and the credentials
 * are the options'.
 */
export type SearchElasticNative = Omit<ClientOptions, 'node' | 'nodes' | 'auth' | 'cloud'>;

/**
 * The setup of `SearchElastic`: `.configure(...)`, `.native(...)` with the options of the client,
 * `.attach()`.
 */
export class SearchElasticSetup extends SearchSetup<
  SearchElastic,
  SearchElasticOptions,
  SearchElasticOptions,
  SearchElasticNative
> {}

const log = logger.named('leyyo.search.SearchElastic');

/** The keys of the client's options that the options of the engine set. */
const OWN_KEYS = ['node', 'nodes', 'auth', 'cloud'] as const;
/** The index of the records (`getRecord`, `setRecordIf`): documents `{ value }` by the key. */
const RECORDS = 'leyyo_search_records';

/** A record as the realtime get reads it: its value and the version a conditional write names. */
interface ElasticRecord {
  readonly value: string;
  readonly seqNo: number;
  readonly primaryTerm: number;
}

/**
 * An Elasticsearch engine: `SearchElastic.create().configure(SEARCH_ELASTIC_CONFIG).attach()`
 * reads `SEARCH_ELASTIC_*`, `.configure({ nodes, apiKey })` takes the options. An index is an Elasticsearch index mapped with `dynamic: false`: the declared
 * fields are mapped, undeclared ones only kept in `_source`. The id is the document's `_id` and
 * a `keyword` field `id`; dates are `date` fields of epoch milliseconds. Writes wait for the
 * refresh, so they are visible to searches when they return.
 */
export class SearchElastic extends SearchBase<Client, SearchElasticOptions> {
  override readonly hasFacets: boolean = true;
  /** Boosts the text fields by their weight in the query (`title^3`). */
  override readonly hasFieldWeights: boolean = true;
  /** Searches the synonyms of a word of a query too (expanded in the query). */
  override readonly hasSynonyms: boolean = true;
  /** `fuzziness: 'AUTO'` on the words of a query, or none. */
  override readonly hasTypoSettings: boolean = true;
  private readonly _library: SearchElasticNative;
  /** The client library, loaded on the first open. */
  private _elastic: typeof ElasticModule | undefined;

  /** The setup of an Elasticsearch engine. */
  static create(name?: string): SearchElasticSetup {
    return new SearchElasticSetup(
      name,
      (settings, n, library, hooks) => new SearchElastic(n, settings, library, hooks),
      SearchElasticConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SearchSettings<SearchElasticOptions, SearchElasticOptions>,
    library: SearchElasticNative | undefined,
    hooks: HookSet<SearchHook> | undefined,
  ) {
    super('elastic', name, settings, library, hooks);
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
  protected override toOptions(values: SearchElasticOptions): SearchElasticOptions {
    this._checkTransport(values);
    return values;
  }

  /**
   * Reports the connection to the transport policy of `@leyyo/core` (common-1660): off loopback
   * every node goes over `https://` with the certificate verified, unless the engine has an
   * exception (`insecure`).
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  private _checkTransport(options: SearchElasticOptions): void {
    // caFingerprint pins the CA, so the certificate is still checked without rejectUnauthorized.
    const isUnverified =
      this._library.tls?.rejectUnauthorized === false && this._library.caFingerprint === undefined;
    for (const node of options.nodes) {
      transportPolicy.check({
        kind: 'elastic',
        name: this.name,
        address: node,
        tls: !/^https:/i.test(node) ? 'none' : isUnverified ? 'unverified' : 'verified',
        hasCredentials: options.apiKey !== undefined || options.username !== undefined,
        insecure: options.insecure,
        setting:
          'SEARCH_ELASTIC_NODES (https://), the tls of .native(...) (a private CA: tls: { ca }, or caFingerprint), or SEARCH_ELASTIC_INSECURE_REASON',
      });
    }
  }

  /** The built-in language analyzers, one per text field. */
  override get languages(): readonly SearchLanguage[] {
    return SearchLanguageItems;
  }

  /**
   * Loads the client library (an application whose engine never opens never loads it) and creates
   * the client; the nodes and the credentials of the options win over `.native(...)`.
   */
  protected async open(): Promise<Client> {
    this._elastic ??= await import('@elastic/elasticsearch');
    const { Client } = this._elastic;
    const { nodes, apiKey, username, password } = this.resolved();
    for (const key of OWN_KEYS) {
      if ((this._library as ClientOptions)[key] !== undefined) {
        log.warn('an option of .native(...) is overridden by the options', {
          option: key,
          engine: this.name,
        });
      }
    }
    const library = Object.fromEntries(
      Object.entries(this._library).filter(([k]) => !(OWN_KEYS as readonly string[]).includes(k)),
    ) as SearchElasticNative;
    const auth =
      apiKey === undefined
        ? username === undefined
          ? undefined
          : { username, password: password ?? '' }
        : { apiKey };
    const client = new Client({
      ...library,
      nodes: [...nodes],
      ...(auth === undefined ? {} : { auth }),
    });
    try {
      await client.info();
    } catch (e) {
      await client.close();
      throw e;
    }
    return client;
  }

  protected async shut(native: Client): Promise<void> {
    await native.close();
  }

  protected async check(native: Client): Promise<void> {
    await native.info();
  }

  protected async existsIndex(native: Client, index: string): Promise<boolean> {
    return native.indices.exists({ index });
  }

  protected async makeIndex(native: Client, index: string, shape: SearchIndexShape): Promise<void> {
    await native.indices.create({
      index,
      mappings: { dynamic: false, properties: this._propertiesOf(shape) },
    });
  }

  protected async updateIndex(
    native: Client,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    // The analyzer of a mapped text field never changes: it keeps its mapping.
    const result = await native.indices.getMapping({ index });
    const known = Object.values(result)[0]?.mappings.properties ?? {};
    const properties = this._propertiesOf(shape);
    for (const [name, property] of Object.entries(properties)) {
      const mapped = known[name];
      if (property.type === 'text' && mapped?.type === 'text') {
        if (mapped.analyzer !== property.analyzer) {
          this.warnKeptLanguage(index, name, shape.fields[name]?.language, mapped.analyzer);
        }
        properties[name] = mapped;
      }
    }
    await native.indices.putMapping({ index, dynamic: false, properties });
  }

  protected async removeIndex(native: Client, index: string): Promise<void> {
    await native.indices.delete({ index });
  }

  protected async upsertDocuments(
    native: Client,
    index: string,
    documents: readonly SearchDocument[],
    _shape: SearchIndexShape,
    write: SearchWrite,
  ): Promise<void> {
    // A bulk write would make a missing index with a dynamic mapping.
    if (!(await native.indices.exists({ index }))) {
      throw new SearchQueryError({
        connection: this.name,
        driver: this.tech,
        op: 'upsert',
        index,
        reason: 'no-index',
      });
    }
    const result = await native.bulk({
      refresh: write.isWaiting ? 'wait_for' : false,
      operations: documents.flatMap((d) => [{ index: { _index: index, _id: d.id } }, d]),
    });
    this._assertItems(result, index, 'upsert');
  }

  protected async fetchDocuments(
    native: Client,
    index: string,
    ids: readonly string[],
  ): Promise<SearchDocument[]> {
    const result = await native.mget<SearchDocument>({ index, ids: [...ids] }, this._request());
    return result.docs.flatMap((d) => {
      if ('error' in d) {
        throw this._itemError(d.error, 404, index, 'get', d._id);
      }
      return d.found && d._source !== undefined ? [d._source] : [];
    });
  }

  protected async deleteDocuments(
    native: Client,
    index: string,
    ids: readonly string[],
    write: SearchWrite,
  ): Promise<void> {
    const result = await native.bulk({
      refresh: write.isWaiting ? 'wait_for' : false,
      operations: ids.map((i) => ({ delete: { _index: index, _id: i } })),
    });
    this._assertItems(result, index, 'delete');
  }

  protected async countDocuments(native: Client, index: string): Promise<number> {
    return (await native.count({ index }, this._request())).count;
  }

  protected async searchDocuments(
    native: Client,
    index: string,
    query: SearchQuery,
  ): Promise<SearchPage> {
    const result = await native.search<SearchDocument>(
      {
        index,
        query: searchQueryDsl.query(query) as NonNullable<estypes.QueryDslQueryContainer>,
        sort: searchQueryDsl.sort(query) as estypes.SortCombinations[],
        from: query.offset,
        size: query.limit,
        track_total_hits: true,
        ...(query.facets.length === 0
          ? {}
          : {
              aggs: searchQueryDsl.aggs(query),
            }),
      },
      this._request(),
    );
    this._assertWhole(result, index);
    const { total } = result.hits;
    return {
      items: result.hits.hits.flatMap((h) => (h._source === undefined ? [] : [h._source])),
      total: typeof total === 'number' ? total : (total?.value ?? 0),
      ...(query.facets.length === 0
        ? {}
        : { facets: searchQueryDsl.facets(query, result.aggregations) }),
    };
  }

  /**
   * Creates the index of the records when it is missing: one shard, `value` a keyword that is kept
   * but never indexed (a record is only read by its id). Another process that made it at the same
   * time is no failure.
   */
  protected override async prepareRecords(native: Client): Promise<void> {
    if (await native.indices.exists({ index: RECORDS }, this._request())) {
      return;
    }
    try {
      await native.indices.create(
        {
          index: RECORDS,
          settings: { number_of_shards: 1, auto_expand_replicas: '0-1' },
          mappings: {
            dynamic: false,
            properties: { value: { type: 'keyword', index: false, doc_values: false } },
          },
        },
        this._request(),
      );
    } catch (e) {
      if (!this._isAlreadyMade(e)) {
        throw e;
      }
    }
  }

  /** The value of a record, read by a realtime get, so it sees the latest write without a refresh. */
  protected override async readRecord(native: Client, key: string): Promise<string | undefined> {
    return (await this._recordOf(native, key))?.value;
  }

  /**
   * Writes a record only while it holds `expected`. Atomic through the version Elasticsearch keeps
   * per document: a new record is created with `op_type: create`, which fails with 409 when another
   * process made it first; a change or a removal names the `_seq_no` and `_primary_term` it read,
   * which fail with 409 when another write came in between. A failed condition is `false`.
   */
  protected override async writeRecordIf(
    native: Client,
    key: string,
    expected: string | undefined,
    next: string | undefined,
  ): Promise<boolean> {
    const current = await this._recordOf(native, key);
    if (current?.value !== expected) {
      return false;
    }
    try {
      if (current === undefined) {
        if (next !== undefined) {
          await native.index({
            index: RECORDS,
            id: key,
            document: { value: next },
            op_type: 'create',
          });
        }
      } else {
        const version = { if_seq_no: current.seqNo, if_primary_term: current.primaryTerm };
        if (next === undefined) {
          await native.delete({ index: RECORDS, id: key, ...version });
        } else {
          await native.index({ index: RECORDS, id: key, document: { value: next }, ...version });
        }
      }
      return true;
    } catch (e) {
      // 409: another write won; 404: another process removed the record in between.
      if (this._statusOf(e) === 409 || this._statusOf(e) === 404) {
        return false;
      }
      throw e;
    }
  }

  protected errorClassOf(e: unknown): SearchErrorClass | undefined {
    // Before the library is loaded no error is one of its own.
    const errors = this._elastic?.errors;
    if (errors === undefined) {
      return undefined;
    }
    if (e instanceof errors.ResponseError) {
      return this.classOfStatus(e.meta.statusCode ?? 0);
    }
    if (e instanceof errors.ConnectionError || e instanceof errors.NoLivingConnectionsError) {
      return SearchUnavailableError;
    }
    if (e instanceof errors.TimeoutError) {
      return SearchTimeoutError;
    }
    return undefined;
  }

  /**
   * The options of a request: the signal of the call, so a call that ran out of its time closes its
   * request and Elasticsearch cancels the search task of a closed connection.
   */
  private _request(): { signal?: AbortSignal } {
    const signal = this.callSignal;
    return signal === undefined ? {} : { signal };
  }

  /** A record with its version by a realtime get; `undefined` when there is none. */
  private async _recordOf(native: Client, key: string): Promise<ElasticRecord | undefined> {
    try {
      const result = await native.get<{ value?: unknown }>(
        { index: RECORDS, id: key, realtime: true },
        this._request(),
      );
      const value = result._source?.value;
      if (
        !result.found ||
        typeof value !== 'string' ||
        result._seq_no === undefined ||
        result._primary_term === undefined
      ) {
        return undefined;
      }
      return { value, seqNo: result._seq_no, primaryTerm: result._primary_term };
    } catch (e) {
      if (this._statusOf(e) === 404) {
        return undefined;
      }
      throw e;
    }
  }

  /** The HTTP status of a response error of the client; `undefined` for any other error. */
  private _statusOf(e: unknown): number | undefined {
    const errors = this._elastic?.errors;
    return errors !== undefined && e instanceof errors.ResponseError
      ? e.meta.statusCode
      : undefined;
  }

  /** Whether an error says the index exists already (another process made it at the same time). */
  private _isAlreadyMade(e: unknown): boolean {
    const errors = this._elastic?.errors;
    if (errors === undefined || !(e instanceof errors.ResponseError) || e.meta.statusCode !== 400) {
      return false;
    }
    const body = e.meta.body as { error?: { type?: unknown } } | undefined;
    return body?.error?.type === 'resource_already_exists_exception';
  }

  /**
   * Fails a search whose answer is not whole: a shard that failed or ran out of time leaves its
   * matches out of a 200 answer, which would be a short page presented as complete.
   * @throws {SearchTimeoutError} when a shard ran out of time.
   * @throws {SearchEngineError} when a shard failed.
   */
  private _assertWhole(result: estypes.SearchResponse<SearchDocument>, index: string): void {
    const failed = result._shards.failed;
    if (result.timed_out) {
      throw new SearchTimeoutError({
        connection: this.name,
        driver: this.tech,
        op: 'search',
        index,
        reason: 'shard-timeout',
      });
    }
    if (failed > 0) {
      throw new SearchEngineError({
        connection: this.name,
        driver: this.tech,
        op: 'search',
        index,
        reason: 'shards-failed',
        failed,
        total: result._shards.total,
        type: result._shards.failures?.[0]?.reason.type,
      });
    }
  }

  /** The error of a failed item of a bulk or mget call, as an error class of the package. */
  private _itemError(
    cause: estypes.ErrorCause,
    status: number,
    index: string,
    op: string,
    id: string | null | undefined,
  ): BaseError {
    const cls = this.classOfStatus(status) ?? SearchQueryError;
    return new cls({
      connection: this.name,
      driver: this.tech,
      op,
      index,
      id,
      type: cause.type,
      reason: cause.reason,
    });
  }

  /**
   * Fails with the first failed item of a bulk call.
   * @throws {SearchQueryError} and the other error classes, by the status of the item.
   */
  private _assertItems(result: estypes.BulkResponse, index: string, op: string): void {
    if (!result.errors) {
      return;
    }
    for (const item of result.items) {
      for (const done of Object.values(item)) {
        if (done.error !== undefined) {
          throw this._itemError(done.error, done.status, index, op, done._id);
        }
      }
    }
  }

  /** The mapped properties of a shape (`searchQueryDsl.properties`) as the client types them. */
  private _propertiesOf(shape: SearchIndexShape): Record<string, estypes.MappingProperty> {
    return searchQueryDsl.properties(shape);
  }
}
