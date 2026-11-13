import { logger, type BaseError, type HookSet } from '@leyyo/core';
import { Client, errors, type ClientOptions, type estypes } from '@elastic/elasticsearch';
import {
  SearchAuthenticationError,
  SearchBase,
  SearchQueryError,
  SearchQuotaError,
  SearchSetup,
  SearchUnavailableError,
  type SearchClause,
  type SearchDocument,
  type SearchErrorClass,
  type SearchFieldType,
  type SearchIndexShape,
  type SearchWrite,
  type SearchPage,
  type SearchQuery,
  type SearchSettings,
  type SearchHook,
  SEARCH_FACET_VALUES,
  type SearchFacets,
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

const log = logger.named('leyyo.search.elastic');

/** The keys of the client's options that the options of the engine set. */
const OWN_KEYS = ['node', 'nodes', 'auth', 'cloud'] as const;

/** A query of Elasticsearch's DSL. */
type Dsl = NonNullable<estypes.QueryDslQueryContainer>;

/** The source field that keeps the id, so it can be sorted on (`_id` cannot). */
const ID_KEY = 'id';

/** A text chunk of a query worth searching: it has a letter or a digit. */
const WORDY = /[\p{L}\p{N}]/u;

const PROPERTIES: Readonly<Record<SearchFieldType, estypes.MappingProperty>> = {
  text: { type: 'text' },
  keyword: { type: 'keyword' },
  number: { type: 'double' },
  boolean: { type: 'boolean' },
  date: { type: 'date', format: 'epoch_millis' },
};

/**
 * An Elasticsearch engine: `SearchElastic.create().configure(SEARCH_ELASTIC_CONFIG).attach()`
 * reads `SEARCH_ELASTIC_*`, `.configure({ nodes, apiKey })` takes the options. An index is an Elasticsearch index mapped with `dynamic: false`: the declared
 * fields are mapped, undeclared ones only kept in `_source`. The id is the document's `_id` and
 * a `keyword` field `id`; dates are `date` fields of epoch milliseconds. Writes wait for the
 * refresh, so they are visible to searches when they return.
 */
export class SearchElastic extends SearchBase<Client, SearchElasticOptions> {
  override readonly hasFacets: boolean = true;
  private readonly _library: SearchElasticNative;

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
  }

  /** Creates the client; the nodes and the credentials of the options win over `.native(...)`. */
  protected async open(): Promise<Client> {
    const { nodes, apiKey, username, password } = this.resolved();
    for (const key of OWN_KEYS) {
      if ((this._library as ClientOptions)[key] !== undefined) {
        log.warn(`${key} of .native(...) is overridden by the options`, { engine: this.name });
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
    await native.indices.putMapping({
      index,
      dynamic: false,
      properties: this._propertiesOf(shape),
    });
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
      throw new SearchQueryError({ engine: this.name, op: 'upsert', index, reason: 'no-index' });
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
    const result = await native.mget<SearchDocument>({ index, ids: [...ids] });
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
    return (await native.count({ index })).count;
  }

  protected async searchDocuments(
    native: Client,
    index: string,
    query: SearchQuery,
  ): Promise<SearchPage> {
    const result = await native.search<SearchDocument>({
      index,
      query: this._dslOf(query),
      sort: this._sortOf(query),
      from: query.offset,
      size: query.limit,
      track_total_hits: true,
      ...(query.facets.length === 0 ? {} : { aggs: this._aggsOf(query) }),
    });
    const { total } = result.hits;
    return {
      items: result.hits.hits.flatMap((h) => (h._source === undefined ? [] : [h._source])),
      total: typeof total === 'number' ? total : (total?.value ?? 0),
      ...(query.facets.length === 0 ? {} : { facets: this._facetsOf(query, result.aggregations) }),
    };
  }

  /** A terms aggregation per facet, its values as their keys. */
  private _aggsOf(query: SearchQuery): Record<string, { terms: { field: string; size: number } }> {
    return Object.fromEntries(
      query.facets.map((f) => [f, { terms: { field: f, size: SEARCH_FACET_VALUES } }]),
    );
  }

  /** The counts of the buckets of the facet aggregations (a boolean by its `key_as_string`). */
  private _facetsOf(query: SearchQuery, aggregations: unknown): SearchFacets {
    const found = (aggregations ?? {}) as Record<
      string,
      { buckets?: { key: unknown; key_as_string?: string; doc_count: number }[] }
    >;
    return Object.fromEntries(
      query.facets.map((f) => [
        f,
        Object.fromEntries(
          (found[f]?.buckets ?? []).map((b) => [b.key_as_string ?? String(b.key), b.doc_count]),
        ),
      ]),
    );
  }

  protected errorClassOf(e: unknown): SearchErrorClass | undefined {
    if (e instanceof errors.ResponseError) {
      return this._classOf(e.meta.statusCode ?? 0);
    }
    if (
      e instanceof errors.ConnectionError ||
      e instanceof errors.NoLivingConnectionsError ||
      e instanceof errors.TimeoutError
    ) {
      return SearchUnavailableError;
    }
    return undefined;
  }

  /** The error class of an HTTP status. */
  private _classOf(status: number): SearchErrorClass | undefined {
    if (status === 401 || status === 403) {
      return SearchAuthenticationError;
    }
    if (status === 429) {
      return SearchQuotaError;
    }
    if (status >= 400 && status < 500) {
      return SearchQueryError;
    }
    return status >= 500 ? SearchUnavailableError : undefined;
  }

  /** The error of a failed item of a bulk or mget call, as an error class of the package. */
  private _itemError(
    cause: estypes.ErrorCause,
    status: number,
    index: string,
    op: string,
    id: string | null | undefined,
  ): BaseError {
    const cls = this._classOf(status) ?? SearchQueryError;
    return new cls({ engine: this.name, op, index, id, type: cause.type, reason: cause.reason });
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

  /** The mapped fields of a shape, with `id`. */
  private _propertiesOf(shape: SearchIndexShape): Record<string, estypes.MappingProperty> {
    const properties: Record<string, estypes.MappingProperty> = { [ID_KEY]: { type: 'keyword' } };
    for (const [name, field] of Object.entries(shape.fields)) {
      properties[name] = PROPERTIES[field.type];
    }
    return properties;
  }

  /**
   * The query of a search: every chunk of the text in some `text` field, the last one as a
   * prefix, and the clauses as filters.
   */
  private _dslOf(query: SearchQuery): Dsl {
    const filter = query.where.map((f) =>
      this.foldFilter<Dsl>(f, {
        leaf: (c) => this._leafOf(c),
        and: (parts) => ({ bool: { filter: parts } }),
        or: (parts) => ({ bool: { should: parts, minimum_should_match: 1 } }),
      }),
    );
    const must: Dsl[] = [];
    if (query.query !== '') {
      const fields = Object.entries(query.shape.fields)
        .filter(([, f]) => f.type === 'text')
        .map(([name]) => name);
      const chunks = query.query.split(/\s+/).filter((c) => WORDY.test(c));
      if (fields.length === 0) {
        must.push({ match_none: {} });
      }
      chunks.forEach((chunk, position) => {
        must.push({
          multi_match: {
            query: chunk,
            fields,
            type: position === chunks.length - 1 ? 'bool_prefix' : 'cross_fields',
            operator: 'and',
          },
        });
      });
    }
    return { bool: { must, filter } };
  }

  /** A clause as a query: a negation as the exclusion of what it names. */
  private _leafOf(clause: SearchClause): Dsl {
    const negation = this._negationOf(clause);
    return negation.length > 0
      ? { bool: { must_not: negation } }
      : (this._filterOf(clause) ?? { match_all: {} });
  }

  /** The filter of a clause; `undefined` for a negation. */
  private _filterOf(clause: SearchClause): Dsl | undefined {
    const { name, op, values } = clause;
    const [first, second] = values;
    switch (op) {
      case 'eq':
        return { term: { [name]: { value: first ?? '' } } };
      case 'in':
      case 'intersects':
        return { terms: { [name]: [...values] } };
      case 'includes':
        return { bool: { filter: values.map((v) => ({ term: { [name]: { value: v } } })) } };
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte':
        // Only numbers and dates (epoch milliseconds) take a range.
        return { range: { [name]: { [op]: first as number } } };
      case 'between':
        return { range: { [name]: { gte: first as number, lte: second as number } } };
      case 'starts':
        return { prefix: { [name]: { value: String(first) } } };
      // A wildcard pattern has `*`, `?` and the `\\` that escapes them.
      case 'contains':
        return {
          wildcard: { [name]: { value: `*${String(first).replace(/[\\*?]/g, '\\$&')}*` } },
        };
      case 'matches':
        return { wildcard: { [name]: { value: String(first).replaceAll('\\', '\\\\') } } };
      case 'not-null':
        return { exists: { field: name } };
      case 'not-eq':
      case 'not-in':
      case 'not-intersects':
      case 'null':
        return undefined;
    }
  }

  /** The excluding filter of a negation; none for another clause. */
  private _negationOf(clause: SearchClause): Dsl[] {
    const { name, op, values } = clause;
    switch (op) {
      case 'not-eq':
      case 'not-in':
      case 'not-intersects':
        return [{ terms: { [name]: [...values] } }];
      case 'null':
        return [{ exists: { field: name } }];
      case 'eq':
      case 'in':
      case 'intersects':
      case 'includes':
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte':
      case 'between':
      case 'starts':
      case 'contains':
      case 'matches':
      case 'not-null':
        return [];
    }
  }

  /** The sort of a search; relevance and then the id for none. */
  private _sortOf(query: SearchQuery): estypes.SortCombinations[] {
    if (query.orderBy.length === 0) {
      return [{ _score: { order: 'desc' } }, { [ID_KEY]: { order: 'asc' } }];
    }
    return query.orderBy.map((o) => ({ [o.name]: { order: o.direction, missing: '_last' } }));
  }
}
