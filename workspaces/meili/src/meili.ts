import { type HookSet, logger, networkErrors, transportPolicy } from '@leyyo/core';
import type * as MeiliModule from 'meilisearch';
import type {
  Meilisearch,
  Config,
  Index,
  EnqueuedTaskPromise,
  SearchParams,
  Settings,
} from 'meilisearch';
import {
  SearchAuthenticationError,
  SearchBase,
  type SearchClause,
  type SearchDocument,
  SearchEngineError,
  type SearchErrorClass,
  searchExact,
  type SearchFilterOp,
  SearchFilterOpItems,
  type SearchHook,
  type SearchIndexShape,
  type SearchPage,
  type SearchQuery,
  SearchQueryError,
  type SearchScalar,
  type SearchSettings,
  SearchSetup,
  SearchTimeoutError,
  SearchUnavailableError,
  type SearchWrite,
} from '@leyyo/search';
import { SearchMeiliConfig, type SearchMeiliOptions } from './config/meili.config.ts';

/**
 * The library's own options of `.native(...)`: the client's request timeout, `requestInit` (headers),
 * a custom HTTP client, the client agents, the wait of tasks. The address and the API key are the
 * options'.
 */
export type SearchMeiliNative = Omit<Config, 'host' | 'apiKey'>;

/** The text operators of the filters. */
const TEXT_OPS: readonly SearchFilterOp[] = ['starts', 'contains', 'matches'];

/**
 * The setup of `SearchMeili`: `.configure(...)`, `.native(...)` with the options of the client,
 * `.attach()`.
 */
export class SearchMeiliSetup extends SearchSetup<
  SearchMeili,
  SearchMeiliOptions,
  SearchMeiliOptions,
  SearchMeiliNative
> {}

const log = logger.named('leyyo.search.SearchMeili');

/** The keys of the client's options that the options of the engine set. */
const OWN_KEYS = ['host', 'apiKey'] as const;

/** The ranking rule that applies the `sort` of a search; it is moved first. */
const SORT_RULE = 'sort';

/** The documents read and written at once when the digests of an existing index are filled. */
const FILL_BATCH = 1000;

/** The most passes over the documents of a fill; one without a change ends it. */
const FILL_PASSES = 5;

/** The error types of a failed task, by the error class they map to. */
const TASK_ERRORS: Readonly<Record<string, SearchErrorClass>> = {
  invalid_request: SearchQueryError,
  auth: SearchAuthenticationError,
  system: SearchUnavailableError,
};

/**
 * A Meilisearch engine: `SearchMeili.create().configure(SEARCH_MEILI_CONFIG).attach()` reads
 * `SEARCH_MEILI_*`, `.configure({ url, apiKey })` takes the options. An index is a Meilisearch
 * index with the primary key `id`: the `text` fields are its searchable attributes, the other
 * fields and `id` its filterable and sortable ones, and its ranking rules put `sort` first, so a
 * sort given with a query wins over relevance. Every write waits for its task. Meilisearch does
 * not stem words, so it has no languages; the weights of text fields only order its searchable
 * attributes.
 */
export class SearchMeili extends SearchBase<Meilisearch, SearchMeiliOptions> {
  override readonly hasFacets: boolean = true;
  /** The order of the searchable attributes, heaviest first (Meilisearch's `attribute` rule). */
  override readonly hasFieldWeights: boolean = true;
  /** The `synonyms` setting, each word of a group pointing to the others. */
  override readonly hasSynonyms: boolean = true;
  /** `typoTolerance.enabled`; on when the spec leaves it out, Meilisearch's default. */
  override readonly hasTypoSettings: boolean = true;
  private readonly _library: SearchMeiliNative;
  /** The client library, loaded on the first open. */
  private _meili: typeof MeiliModule | undefined;

  /** The setup of a Meilisearch engine. */
  static create(name?: string): SearchMeiliSetup {
    return new SearchMeiliSetup(
      name,
      (settings, n, library, hooks) => new SearchMeili(n, settings, library, hooks),
      SearchMeiliConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SearchSettings<SearchMeiliOptions, SearchMeiliOptions>,
    library: SearchMeiliNative | undefined,
    hooks: HookSet<SearchHook> | undefined,
  ) {
    super('meili', name, settings, library, hooks);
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
  protected override toOptions(values: SearchMeiliOptions): SearchMeiliOptions {
    this._checkTransport(values);
    return values;
  }

  /**
   * Reports the connection to the transport policy of `@leyyo/core` (common-1660): off loopback the
   * `url` is `https://`, unless the engine has an exception (`insecure`).
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  private _checkTransport(options: SearchMeiliOptions): void {
    transportPolicy.check({
      kind: 'meilisearch',
      name: this.name,
      address: options.url,
      tls: /^https:/i.test(options.url) ? 'verified' : 'none',
      hasCredentials: options.apiKey !== undefined,
      insecure: options.insecure,
      setting: 'SEARCH_MEILI_URL (https://), or SEARCH_MEILI_INSECURE_REASON',
    });
  }

  /**
   * Loads the client library (an application whose engine never opens never loads it) and creates
   * the client; the url and the API key of the options win over `.native(...)`.
   */
  protected async open(): Promise<Meilisearch> {
    this._meili ??= await import('meilisearch');
    const { Meilisearch } = this._meili;
    const { url, apiKey } = this.resolved();
    for (const key of OWN_KEYS) {
      if ((this._library as Config)[key] !== undefined) {
        log.warn('an option of .native(...) is overridden by the options', {
          option: key,
          engine: this.name,
        });
      }
    }
    const library = Object.fromEntries(
      Object.entries(this._library).filter(([k]) => !(OWN_KEYS as readonly string[]).includes(k)),
    ) as SearchMeiliNative;
    const client = new Meilisearch({
      ...library,
      host: url,
      ...(apiKey === undefined ? {} : { apiKey }),
    });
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
      const apiError = this._meili?.MeilisearchApiError;
      if (apiError !== undefined && e instanceof apiError && e.cause?.code === 'index_not_found') {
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
    const { rankingRules, filterableAttributes } = await target.getSettings();
    const set = (hasDigests: boolean): Promise<void> =>
      this._wait(
        target.updateSettings(this._settingsOf(shape, rankingRules ?? [], hasDigests)),
        index,
        'ensure-index',
      );
    // The digests are filterable once every document has them: until then a filter on them fails,
    // it never misses documents, and a fill that was cut off goes on with the next `ensureIndex`.
    const known = (filterableAttributes ?? []) as readonly unknown[];
    const isFilled = this._digestNamesOf(shape).every((n) => known.includes(n));
    let isRight = isFilled || (await this._fillDigests(native, index, shape));
    await set(isRight);
    if (isRight) {
      // A pod of an older version may have written since, without them.
      isRight = await this._fillMissing(native, index, shape);
      if (!isRight) {
        await set(false);
      }
    }
    if (!isRight) {
      log.warn(
        'documents without the digests of their keywords are still written; filters on keywords and the id fail until an ensureIndex finds none',
        { engine: this.name, index },
      );
    }
  }

  protected async removeIndex(native: Meilisearch, index: string): Promise<void> {
    await this._wait(native.deleteIndex(index), index, 'drop-index');
  }

  protected async upsertDocuments(
    native: Meilisearch,
    index: string,
    documents: readonly SearchDocument[],
    shape: SearchIndexShape,
    write: SearchWrite,
  ): Promise<void> {
    // Meilisearch makes a missing index on a write; fail instead, like the other drivers.
    await native.getRawIndex(index);
    const task = native
      .index(index)
      .addDocuments(
        documents.map((d) => ({ ...this._given(d), ...searchExact.digestsOf(d, shape, true) })),
      );
    await (write.isWaiting ? this._wait(task, index, 'upsert') : task);
  }

  protected async fetchDocuments(
    native: Meilisearch,
    index: string,
    ids: readonly string[],
  ): Promise<SearchDocument[]> {
    const found = await native
      .index(index)
      .getDocuments<SearchDocument>({ ids: [...ids], limit: ids.length });
    return found.results.map((d) => this._given(d));
  }

  protected async deleteDocuments(
    native: Meilisearch,
    index: string,
    ids: readonly string[],
    write: SearchWrite,
  ): Promise<void> {
    const task = native.index(index).deleteDocuments([...ids]);
    await (write.isWaiting ? this._wait(task, index, 'delete') : task);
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
      ...(query.where.length === 0
        ? {}
        : {
            filter: query.where.map((f) =>
              this.foldFilter(f, {
                leaf: (c) => this._filterOf(c),
                and: (parts) => `(${parts.join(' AND ')})`,
                or: (parts) => `(${parts.join(' OR ')})`,
              }),
            ),
          }),
      ...(query.orderBy.length === 0
        ? {}
        : { sort: query.orderBy.map((o) => `${o.name}:${o.direction}`) }),
      ...(query.facets.length === 0 ? {} : { facets: [...query.facets] }),
    } satisfies SearchParams;
    const result = await native.index(index).search<SearchDocument, typeof params>(
      query.query || null,
      params,
      // A search that ran out of its time closes its request.
      this.callSignal === undefined ? undefined : { signal: this.callSignal },
    );
    return {
      items: result.hits.slice(query.offset).map((d) => this._given(d)),
      total: result.totalHits,
      // Meilisearch counts up to maxValuesPerFacet (100 by default) values of each.
      ...(query.facets.length === 0 ? {} : { facets: result.facetDistribution ?? {} }),
    };
  }

  protected errorClassOf(e: unknown): SearchErrorClass | undefined {
    // Before the library is loaded no error is one of its own.
    if (this._meili === undefined) {
      return undefined;
    }
    const {
      MeilisearchApiError,
      MeilisearchRequestError,
      MeilisearchRequestTimeOutError,
      MeilisearchTaskTimeOutError,
    } = this._meili;
    if (e instanceof MeilisearchRequestTimeOutError || e instanceof MeilisearchTaskTimeOutError) {
      return SearchTimeoutError;
    }
    if (e instanceof MeilisearchRequestError) {
      // A request without an answer: the server unreachable or the connection broken is
      // unavailable; any other failure (a bad address, TLS, an aborted request) fails the call only.
      return networkErrors.isNetwork(e) ? SearchUnavailableError : undefined;
    }
    if (!(e instanceof MeilisearchApiError)) {
      return undefined;
    }
    return this.classOfStatus(e.response.status);
  }

  /**
   * Waits for a task as long as the call may take (`timeoutMs`; the library alone gives up after
   * 5 seconds), or as `defaultWaitOptions` of `.native(...)` says, failing when it did not succeed.
   * @throws {SearchQueryError} and the other error classes, by the error type of the task.
   */
  private async _wait(task: EnqueuedTaskPromise, index: string, op: string): Promise<void> {
    const timeout = this._library.defaultWaitOptions?.timeout ?? this.callTimeLeftMs ?? 0;
    const done = await task.waitTask({ timeout });
    if (done.status === 'succeeded') {
      return;
    }
    const error = done.error;
    const cls = (error === null ? undefined : TASK_ERRORS[error.type]) ?? SearchEngineError;
    throw new cls({
      connection: this.name,
      driver: this.tech,
      op,
      index,
      task: done.uid,
      status: done.status,
      reason: error?.code,
      message: error?.message,
    });
  }

  /**
   * The settings of an index of the shape, its other ranking rules kept after `sort`. The text
   * fields are searchable heaviest first (a stable sort keeps the order of the spec for equal
   * weights); every word of a group of synonyms points to the others. Without `hasDigests` the
   * digests are not filterable.
   */
  private _settingsOf(
    shape: SearchIndexShape,
    rankingRules: readonly string[],
    hasDigests: boolean,
  ): Settings {
    const fields = Object.entries(shape.fields);
    const texts = fields
      .filter(([, f]) => f.type === 'text')
      .sort(([, a], [, b]) => b.weight - a.weight)
      .map(([n]) => n);
    const others = fields.filter(([, f]) => f.type !== 'text').map(([n]) => n);
    const sortable = fields
      .filter(([, f]) => !f.isArray && f.type !== 'text' && f.type !== 'boolean')
      .map(([n]) => n);
    return {
      // Never `*`, which has the digests too.
      searchableAttributes: texts.length > 0 ? texts : others.length > 0 ? others : ['id'],
      filterableAttributes: ['id', ...others, ...(hasDigests ? this._digestNamesOf(shape) : [])],
      sortableAttributes: ['id', ...sortable],
      rankingRules: [SORT_RULE, ...rankingRules.filter((r) => r !== SORT_RULE)],
      synonyms: this._synonymMapOf(shape),
      typoTolerance: { enabled: shape.typos ?? true },
    };
  }

  /** The `synonyms` setting: every word to the others of its groups (a word may be in several). */
  private _synonymMapOf(shape: SearchIndexShape): Record<string, string[]> {
    const others = new Map<string, Set<string>>();
    for (const group of shape.synonyms) {
      for (const word of group) {
        const set = others.get(word) ?? new Set<string>();
        group.filter((o) => o !== word).forEach((o) => set.add(o));
        others.set(word, set);
      }
    }
    return Object.fromEntries([...others].map(([w, set]) => [w, [...set]]));
  }

  /** The digest fields of an index: its keywords and the id. */
  private _digestNamesOf(shape: SearchIndexShape): string[] {
    return [searchExact.nameOf('id'), ...searchExact.names(shape)];
  }

  /** A document without the digests of its keywords. */
  private _given(document: SearchDocument): SearchDocument {
    return Object.fromEntries(
      Object.entries(document).filter(([k]) => !searchExact.isExact(k)),
    ) as SearchDocument;
  }

  /**
   * Gives the documents of an index made before the digests theirs. Only the digests are written,
   * so a document another process writes meanwhile keeps its new content; the passes go on until
   * one finds every digest right.
   * @returns whether one did; `false` while documents without them are still written.
   */
  private async _fillDigests(
    native: Meilisearch,
    index: string,
    shape: SearchIndexShape,
  ): Promise<boolean> {
    for (let pass = 0; pass < FILL_PASSES; pass++) {
      if (await this._fillPass(native, index, shape)) {
        return true;
      }
      if (pass === 0) {
        log.info('the documents of an index get the digests of their keywords', {
          engine: this.name,
          index,
        });
      }
    }
    return false;
  }

  /**
   * Gives their digests to the documents that have none, found with a filter: one cheap request
   * when there is none. They come from a pod of an older version, or were passed over by a fill
   * while others were deleted.
   * @returns whether none is left; `false` while they are still written.
   */
  private async _fillMissing(
    native: Meilisearch,
    index: string,
    shape: SearchIndexShape,
  ): Promise<boolean> {
    const target = native.index<SearchDocument>(index);
    const keywords = Object.keys(shape.fields).filter((n) => shape.fields[n]?.type === 'keyword');
    const filter = [
      `${searchExact.nameOf('id')} NOT EXISTS`,
      ...keywords.map((n) => `(${n} IS NOT NULL AND ${searchExact.nameOf(n)} NOT EXISTS)`),
    ].join(' OR ');
    const fields = ['id', ...keywords, ...this._digestNamesOf(shape)];
    // A full page is the rest of many; only the short ones count as writes that go on.
    for (let pass = 0; pass < FILL_PASSES;) {
      this.callSignal?.throwIfAborted();
      const { results } = await target.getDocuments({ filter, limit: FILL_BATCH, fields });
      const patches = this._patchesOf(results, shape);
      if (patches.length === 0) {
        return true;
      }
      if (!(await this._patch(target, index, patches, shape))) {
        return false;
      }
      pass += results.length < FILL_BATCH ? 1 : 0;
    }
    return false;
  }

  /**
   * Writes digests to documents and reads these again until every digest fits: a document another
   * process wrote between its read and the patch got the digest of its old content, which no
   * filter for missing ones finds.
   * @returns whether they fit in the end.
   */
  private async _patch(
    target: Index<SearchDocument>,
    index: string,
    patches: readonly SearchDocument[],
    shape: SearchIndexShape,
  ): Promise<boolean> {
    const ids = patches.map((p) => p.id);
    const keywords = Object.keys(shape.fields).filter((n) => shape.fields[n]?.type === 'keyword');
    const fields = ['id', ...keywords, ...this._digestNamesOf(shape)];
    let left = patches;
    for (let pass = 0; pass < FILL_PASSES; pass++) {
      this.callSignal?.throwIfAborted();
      // A document deleted meanwhile stays deleted.
      const task = target.updateDocuments([...left], { skipCreation: true });
      await this._wait(task, index, 'ensure-index');
      const { results } = await target.getDocuments({ ids, limit: ids.length, fields });
      left = this._patchesOf(results, shape);
      if (left.length === 0) {
        return true;
      }
    }
    return false;
  }

  /** The digests to write to stored documents that lack them or have wrong ones. */
  private _patchesOf(
    documents: readonly SearchDocument[],
    shape: SearchIndexShape,
  ): SearchDocument[] {
    return documents.flatMap((d) => {
      const patch = searchExact.patchOf(d, shape, true);
      return patch === undefined ? [] : [{ id: d.id, ...patch }];
    });
  }

  /** One pass of a fill; `true` when every document had its digests. */
  private async _fillPass(
    native: Meilisearch,
    index: string,
    shape: SearchIndexShape,
  ): Promise<boolean> {
    const target = native.index<SearchDocument>(index);
    const digests = this._digestNamesOf(shape);
    const keywords = Object.keys(shape.fields).filter((n) => shape.fields[n]?.type === 'keyword');
    const fields = ['id', ...keywords, ...digests];
    let isRight = true;
    for (let offset = 0; ; offset += FILL_BATCH) {
      // A call that ran out of its time writes nothing more; the next `ensureIndex` goes on.
      this.callSignal?.throwIfAborted();
      const { results } = await target.getDocuments({ offset, limit: FILL_BATCH, fields });
      const patches = this._patchesOf(results, shape);
      if (patches.length > 0) {
        isRight = false;
        // A document deleted meanwhile stays deleted.
        const task = target.updateDocuments(patches, { skipCreation: true });
        await this._wait(task, index, 'ensure-index');
      }
      if (results.length < FILL_BATCH) {
        // A delete meanwhile moves the pages, so a document may have been passed over;
        // `_fillMissing` finds it.
        return isRight;
      }
    }
  }

  /** A clause as a filter expression of Meilisearch. */
  private _filterOf(clause: SearchClause): string {
    // Meilisearch compares texts without their case; equality and lists run on digests.
    const { name, op, values } = searchExact.clauseOf(clause);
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
      // A document never keeps a null: the field is missing.
      case 'null':
        return `${name} NOT EXISTS`;
      case 'not-null':
        return `${name} EXISTS`;
      // Not in filterOps: Meilisearch has them only as an experimental feature of the server.
      case 'starts':
      case 'contains':
      case 'matches':
        return 'false';
    }
  }

  /**
   * Every operator but the text ones: `CONTAINS` and `STARTS WITH` are an experimental feature
   * that changes the whole server, which a driver does not switch on.
   */
  override get filterOps(): readonly SearchFilterOp[] {
    return SearchFilterOpItems.filter((o) => !TEXT_OPS.includes(o));
  }

  /** A value of a filter expression: a text quoted, with `"` and `\` escaped. */
  private _valueOf(value: SearchScalar): string {
    return typeof value === 'string'
      ? `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
      : String(value);
  }
}
