import {
  Meilisearch,
  MeilisearchApiError,
  MeilisearchRequestError,
  MeilisearchRequestTimeOutError,
  MeilisearchTaskTimeOutError,
  type Config,
  type EnqueuedTaskPromise,
  type SearchParams,
  type Settings,
} from 'meilisearch';
import {
  SearchAuthenticationError,
  SearchEngine,
  SearchEngineError,
  SearchQueryError,
  SearchQuotaError,
  SearchSetup,
  SearchUnavailableError,
  type SearchClause,
  type SearchDocument,
  type SearchErrorClass,
  type SearchIndexShape,
  type SearchPage,
  type SearchQuery,
  type SearchScalar,
  type SearchSetupOptions,
} from '@leyyo/search';

/** Options a Meilisearch setup collects, by setup method. */
export interface MeiliSearchSetupOptions extends SearchSetupOptions {
  readonly meilisearch?: Config;
}

/** The setup of `MeiliSearchEngine`: `.search(...)`, `.meilisearch({ host, apiKey })`, `.attach()`. */
export class MeiliSearchSetup extends SearchSetup<MeiliSearchEngine, MeiliSearchSetupOptions> {
  /** The options of Meilisearch's `Meilisearch` client, passed through; required. */
  meilisearch(config: Config): this {
    return this.set('meilisearch', config);
  }
}

/** The ranking rule that applies the `sort` of a search; it is moved first. */
const SORT_RULE = 'sort';

/** The error types of a failed task, by the error class they map to. */
const TASK_ERRORS: Readonly<Record<string, SearchErrorClass>> = {
  invalid_request: SearchQueryError,
  auth: SearchAuthenticationError,
  system: SearchUnavailableError,
};

/**
 * A Meilisearch engine: `MeiliSearchEngine.create('docs').meilisearch({ host, apiKey }).attach()`.
 * An index is a Meilisearch index with the primary key `id`: the `text` fields are its searchable
 * attributes, the other fields and `id` its filterable and sortable ones, and its ranking rules
 * put `sort` first, so a sort given with a query wins over relevance. Every write waits for its
 * task.
 */
export class MeiliSearchEngine extends SearchEngine<Meilisearch> {
  private readonly _config: Config;

  /** The setup of a Meilisearch engine. */
  static create(name?: string): MeiliSearchSetup {
    return new MeiliSearchSetup(name, (o, n) => new MeiliSearchEngine(n, o), ['meilisearch']);
  }

  protected constructor(name: string | undefined, options: Readonly<MeiliSearchSetupOptions>) {
    super('meili', name, options.search?.timeoutMs);
    // attach() checks that .meilisearch(...) was called.
    this._config = options.meilisearch ?? { host: '' };
  }

  protected async open(): Promise<Meilisearch> {
    const client = new Meilisearch(this._config);
    // The version needs the key, unlike the health check.
    await client.getVersion();
    return client;
  }

  protected shut(): Promise<void> {
    return Promise.resolve();
  }

  protected async check(native: Meilisearch): Promise<void> {
    await native.getVersion();
  }

  protected async existsIndex(native: Meilisearch, index: string): Promise<boolean> {
    try {
      await native.getRawIndex(index);
      return true;
    } catch (e) {
      if (e instanceof MeilisearchApiError && e.cause?.code === 'index_not_found') {
        return false;
      }
      throw e;
    }
  }

  protected async makeIndex(
    native: Meilisearch,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    await this._wait(native.createIndex(index, { primaryKey: 'id' }), index, 'ensure-index');
    await this.updateIndex(native, index, shape);
  }

  protected async updateIndex(
    native: Meilisearch,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    const target = native.index(index);
    const { rankingRules } = await target.getSettings();
    await this._wait(
      target.updateSettings(this._settingsOf(shape, rankingRules ?? [])),
      index,
      'ensure-index',
    );
  }

  protected async removeIndex(native: Meilisearch, index: string): Promise<void> {
    await this._wait(native.deleteIndex(index), index, 'drop-index');
  }

  protected async upsertDocuments(
    native: Meilisearch,
    index: string,
    documents: readonly SearchDocument[],
  ): Promise<void> {
    // Meilisearch makes a missing index on a write; fail instead, like the other drivers.
    await native.getRawIndex(index);
    await this._wait(
      native.index(index).addDocuments(documents.map((d) => ({ ...d }))),
      index,
      'upsert',
    );
  }

  protected async fetchDocuments(
    native: Meilisearch,
    index: string,
    ids: readonly string[],
  ): Promise<SearchDocument[]> {
    const found = await native
      .index(index)
      .getDocuments<SearchDocument>({ ids: [...ids], limit: ids.length });
    return found.results;
  }

  protected async deleteDocuments(
    native: Meilisearch,
    index: string,
    ids: readonly string[],
  ): Promise<void> {
    await this._wait(native.index(index).deleteDocuments([...ids]), index, 'delete');
  }

  protected async countDocuments(native: Meilisearch, index: string): Promise<number> {
    return (await native.index(index).getStats()).numberOfDocuments;
  }

  protected async searchDocuments(
    native: Meilisearch,
    index: string,
    query: SearchQuery,
  ): Promise<SearchPage> {
    const hasText = Object.values(query.shape.fields).some((f) => f.type === 'text');
    if (query.query !== '' && !hasText) {
      // Nothing is searched; still fail on a missing index.
      await native.getRawIndex(index);
      return { items: [], total: 0 };
    }
    // One page from the start gives the exact total (`totalHits`), unlike offset and limit.
    const params = {
      page: 1,
      hitsPerPage: query.offset + query.limit,
      matchingStrategy: 'all',
      ...(query.where.length === 0 ? {} : { filter: query.where.map((c) => this._filterOf(c)) }),
      ...(query.orderBy.length === 0
        ? {}
        : { sort: query.orderBy.map((o) => `${o.name}:${o.direction}`) }),
    } satisfies SearchParams;
    const result = await native
      .index(index)
      .search<SearchDocument, typeof params>(query.query || null, params);
    return { items: result.hits.slice(query.offset), total: result.totalHits };
  }

  protected errorClassOf(e: unknown): SearchErrorClass | undefined {
    if (
      e instanceof MeilisearchRequestError ||
      e instanceof MeilisearchRequestTimeOutError ||
      e instanceof MeilisearchTaskTimeOutError
    ) {
      return SearchUnavailableError;
    }
    if (!(e instanceof MeilisearchApiError)) {
      return undefined;
    }
    const { status } = e.response;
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

  /**
   * Waits for a task, failing when it did not succeed.
   * @throws {SearchQueryError} and the other error classes, by the error type of the task.
   */
  private async _wait(task: EnqueuedTaskPromise, index: string, op: string): Promise<void> {
    const done = await task.waitTask();
    if (done.status === 'succeeded') {
      return;
    }
    const error = done.error;
    const cls = (error === null ? undefined : TASK_ERRORS[error.type]) ?? SearchEngineError;
    throw new cls({
      engine: this.name,
      op,
      index,
      task: done.uid,
      status: done.status,
      reason: error?.code,
      message: error?.message,
    });
  }

  /** The settings of an index of the shape, its other ranking rules kept after `sort`. */
  private _settingsOf(shape: SearchIndexShape, rankingRules: readonly string[]): Settings {
    const fields = Object.entries(shape.fields);
    const texts = fields.filter(([, f]) => f.type === 'text').map(([n]) => n);
    const others = fields.filter(([, f]) => f.type !== 'text').map(([n]) => n);
    const sortable = fields
      .filter(([, f]) => !f.isArray && f.type !== 'text' && f.type !== 'boolean')
      .map(([n]) => n);
    return {
      searchableAttributes: texts.length === 0 ? ['*'] : texts,
      filterableAttributes: ['id', ...others],
      sortableAttributes: ['id', ...sortable],
      rankingRules: [SORT_RULE, ...rankingRules.filter((r) => r !== SORT_RULE)],
    };
  }

  /** A clause as a filter expression of Meilisearch. */
  private _filterOf(clause: SearchClause): string {
    const { name, op, values } = clause;
    const [first, second] = values.map((v) => this._valueOf(v));
    const list = `[${values.map((v) => this._valueOf(v)).join(', ')}]`;
    switch (op) {
      case 'eq':
        return `${name} = ${String(first)}`;
      case 'not-eq':
        return `${name} != ${String(first)}`;
      case 'gt':
        return `${name} > ${String(first)}`;
      case 'gte':
        return `${name} >= ${String(first)}`;
      case 'lt':
        return `${name} < ${String(first)}`;
      case 'lte':
        return `${name} <= ${String(first)}`;
      case 'between':
        return `${name} ${String(first)} TO ${String(second)}`;
      case 'in':
      case 'intersects':
        return `${name} IN ${list}`;
      case 'not-in':
      case 'not-intersects':
        return `${name} NOT IN ${list}`;
      case 'includes':
        return `(${values.map((v) => `${name} = ${this._valueOf(v)}`).join(' AND ')})`;
    }
  }

  /** A value of a filter expression: a text quoted, with `"` and `\` escaped. */
  private _valueOf(value: SearchScalar): string {
    return typeof value === 'string'
      ? `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
      : String(value);
  }
}
