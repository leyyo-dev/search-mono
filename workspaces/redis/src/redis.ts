import { DeveloperError, type HookSet } from '@leyyo/core';
import { cache, CacheQuotaError, CacheServerError, CacheUnavailableError } from '@leyyo/cache';
import {
  CacheRedis,
  redisSingleServer,
  type CacheRedisSetup,
  type RedisClient,
} from '@leyyo/cache-redis';
import {
  SEARCH_FACET_VALUES,
  SearchAuthenticationError,
  SearchBase,
  type SearchClause,
  type SearchDocument,
  type SearchErrorClass,
  type SearchFacets,
  type SearchField,
  type SearchHook,
  type SearchIndexShape,
  type SearchLanguage,
  searchMatcher,
  type SearchPage,
  type SearchQuery,
  SearchQueryError,
  SearchQuotaError,
  type SearchScalar,
  type SearchSettings,
  SearchSetup,
  SearchTimeoutError,
  SearchUnavailableError,
} from '@leyyo/search';
import {
  SEARCH_REDIS_COMMAND_TIMEOUT_MS,
  SearchRedisConfig,
  type SearchRedisOptions,
} from './config/redis.config.ts';
import { redisErrors } from '@leyyo/util-redis';

/** The options of node-redis's `createClient`, as `@leyyo/cache-redis` takes them. */
export type RedisClientOptions = Parameters<CacheRedisSetup['native']>[0];

/** The node-redis client of a Redis search engine. */
export type RedisSearchClient = RedisClient;

/**
 * The setup of `SearchRedis`: `.configure(...)`, `.native(...)` with the options of node-redis for
 * a connection of its own, `.attach()`.
 */
export class SearchRedisSetup extends SearchSetup<
  SearchRedis,
  SearchRedisOptions,
  SearchRedisOptions,
  RedisClientOptions
> {}

/** A reply of FT.SEARCH and FT.AGGREGATE (RESP3). */
interface SearchReply {
  readonly total_results: number;
  readonly results: { readonly extra_attributes?: Record<string, string | undefined> }[];
  /** What the query engine warns of: `Timeout limit was reached` for a cut result. */
  readonly warning?: readonly unknown[];
}

/** How many tag values of an array facet are counted at once. */
const FACET_CONCURRENCY = 16;

/** A reply of FT.INFO (RESP3), as far as the driver reads it. */
interface InfoReply {
  readonly attributes?: readonly Readonly<Record<string, unknown>>[];
  /** `1` while the engine scans the keys for a new or altered index in the background. */
  readonly indexing?: unknown;
  readonly index_definition?: {
    readonly key_type?: string;
    readonly prefixes?: readonly string[];
    readonly default_language?: string;
  };
}

/** How often a new or altered index is asked whether its background scan is over. */
const SCAN_POLL_MS = 5;

/**
 * The characters a TAG value escapes in a query: the punctuation of the query syntax, `*` and `?`
 * of the prefix, suffix and infix forms, and white space.
 */
const TAG_SPECIALS = /[,.<>{}[\]"':;!@#$%^&*?()\-+=~|/\\\s]/g;

/**
 * The characters a wildcard pattern (`w'...'`) escapes: its quote and the backslash, so a value
 * never closes the pattern and adds clauses of its own.
 */
const WILDCARD_SPECIALS = /['\\]/g;

/** Keeps a keyword whole: the unit separator never shows in a value. */
const SEPARATOR = '\u001f';

/** The query dialect of every search. */
const DIALECT = '2';

/** The part of the key of a record after the key prefix (`getRecord`, `setRecordIf`). */
const RECORDS = 'leyyo_search_records';

/**
 * Compares and writes a record in one script, which Redis runs without any other command in
 * between: `KEYS[1]` the record, `ARGV[1]` the value expected, `ARGV[2]` the next one (none: the
 * record is removed). Answers 1 when it wrote, 0 when the record held another value or none.
 */
const COMPARE_AND_SET = `if redis.call('GET', KEYS[1]) ~= ARGV[1] then
  return 0
end
if #ARGV == 1 then
  redis.call('DEL', KEYS[1])
else
  redis.call('SET', KEYS[1], ARGV[2])
end
return 1`;

/** The shortest prefix the query engine expands (`MINPREFIX`). */
const MIN_PREFIX = 2;

/** The `LANGUAGE` of an index, by language: its stemmer. */
const LANGUAGES: Readonly<Record<SearchLanguage, string>> = {
  en: 'english',
  tr: 'turkish',
  de: 'german',
  fr: 'french',
  es: 'spanish',
  it: 'italian',
  pt: 'portuguese',
  nl: 'dutch',
  ru: 'russian',
};

/**
 * A search engine on Redis with its query engine (Redis 8, or Redis Stack), on a connection of
 * `@leyyo/cache-redis`: `SearchRedis.create().configure(SEARCH_REDIS_CONFIG).attach()` reads
 * `SEARCH_REDIS_*`, `.configure({ url })` takes the options. At bootstrap it shares an attached
 * `CacheRedis` with the same `url` and `prefix` and `.native(...)`, or opens one of its own, which
 * it closes with itself. It runs on one Redis server only: a cluster or a proxy, shared or its own,
 * is the developer error `leyyo.cache.redis.not-single-server` at the start. A document is the JSON `search:<index>:<id>`, kept as it was given; the
 * index is the query engine index `search:<index>` on those keys. Writes are indexed before they
 * return. Redis keeps data in memory: use a Redis kept for search, with persistence, never the
 * cache one.
 */
export class SearchRedis extends SearchBase<RedisSearchClient, SearchRedisOptions> {
  override readonly hasFacets: boolean = true;
  /** `LANGUAGE` is a setting of the whole index. */
  override readonly hasFieldLanguages: boolean = false;
  /** `WEIGHT` of a TEXT attribute. */
  override readonly hasFieldWeights: boolean = true;
  /**
   * Synonyms in the query: the query engine expands its own groups (`FT.SYNUPDATE`) only for words
   * outside a field (`@name:(...)`), so the driver writes every word with its synonyms.
   */
  override readonly hasSynonyms: boolean = true;
  /** Fuzzy terms: `%word%` (1 edit) from 5 letters, `%%word%%` (2) from 9. */
  override readonly hasTypoSettings: boolean = true;
  private readonly _library: RedisClientOptions | undefined;
  private readonly _known = new Set<string>();
  /**
   * The connection of `@leyyo/cache-redis` behind each client it opened, its own or a shared one. A client that opened after
   * the timeout of connect stays here until `shut` closes it, so it never takes the live one's place.
   */
  private readonly _opened = new Map<
    RedisSearchClient,
    { readonly connection: CacheRedis; readonly isOwned: boolean }
  >();

  /** The setup of a Redis search engine. */
  static create(name?: string): SearchRedisSetup {
    return new SearchRedisSetup(
      name,
      (settings, n, library, hooks) => new SearchRedis(n, settings, library, hooks),
      SearchRedisConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SearchSettings<SearchRedisOptions, SearchRedisOptions>,
    library: RedisClientOptions | undefined,
    hooks: HookSet<SearchHook> | undefined,
  ) {
    super('redis', name, settings, library, hooks);
    this._library = library;
  }

  /** The stemmers of the query engine. */
  override get languages(): readonly SearchLanguage[] {
    return Object.keys(LANGUAGES) as SearchLanguage[];
  }

  /** The connection of `@leyyo/cache-redis` it works on, its own or a shared one, once it is open. */
  get connection(): CacheRedis | undefined {
    if (!this.isConnected) {
      return undefined;
    }
    const live = this.native;
    for (const [opened, entry] of this._opened) {
      if (this.clientOf(opened) === live) {
        return entry.connection;
      }
    }
    return undefined;
  }

  /**
   * Shares an attached cache connection with the same parameters, or opens one of its own, and
   * checks that it runs on one Redis server: the Query Engine does not span the shards of a Redis
   * Cluster, and a proxy does not pass its commands.
   * @throws {DeveloperError} `leyyo.search.ambiguous-share` when several attached connections
   * match.
   * @throws {DeveloperError} `leyyo.cache.redis.not-single-server` when the shared connection is
   * set up with `.cluster()` or `.proxy()`, or the server is a cluster node or a proxy.
   */
  protected async open(): Promise<RedisSearchClient> {
    const { url, prefix, insecure } = this.resolved();
    const user = { area: 'search', name: this.name };
    // Its own connection asks the server what it is before it opens (`@leyyo/cache-redis`).
    const setup = CacheRedis.create(this.name)
      .configure({ url, prefix, insecure })
      .singleServer(user);
    const own = (this._library === undefined ? setup : setup.native(this._library)).$leyyo.build();
    const attached = cache.list().filter((c): c is CacheRedis => c instanceof CacheRedis);
    const shared = this.shareOf(own, attached, 'cache');
    if (shared !== undefined) {
      // What the setup says comes first, before anything connects.
      redisSingleServer.assertShareable(shared, user);
      // A shared connection may not be open yet when this engine starts first; opening it again
      // is nothing, and its own host closes it.
      await shared.connect();
      // Then what the server answers. The connection is set up as a single server (checked
      // above), so its client is a single one.
      await redisSingleServer.verify(shared.native as RedisClient, user);
    } else {
      try {
        await own.connect();
        await this._answered('PING', () => own.native.ping());
      } catch (e) {
        await own.close();
        throw e;
      }
    }
    const connection = shared ?? own;
    // Both checks above guarantee a single server, so the client is a single one.
    const native = connection.native as RedisClient;
    this._opened.set(native, { connection, isOwned: shared === undefined });
    return native;
  }

  protected async shut(native: RedisSearchClient): Promise<void> {
    // A late client of a shared connection is the live one's connection too: it stays open.
    if (this.isConnected && this._opened.get(native)?.connection === this.connection) {
      return;
    }
    const opened = this._opened.get(native);
    this._opened.delete(native);
    if (!this.isConnected) {
      this._known.clear();
    }
    if (opened?.isOwned === true) {
      await opened.connection.close();
    }
  }

  /**
   * The current client of the connection behind `native`: `@leyyo/cache-redis` replaces the client
   * of a connection whose command ran out of time and closes the old one, so the client `open`
   * gave is never kept; every call reads it from the connection. The one `open` gave once the
   * connection is closed.
   */
  protected override clientOf(native: RedisSearchClient): RedisSearchClient {
    const connection = this._opened.get(native)?.connection;
    if (connection === undefined) {
      return native;
    }
    try {
      // Opened as a single server (checked in open), so its client is a single one.
      return connection.native as RedisClient;
    } catch (e) {
      // `leyyo.cache.not-open`: the connection was closed; its old client answers with its error.
      if (e instanceof DeveloperError) {
        return native;
      }
      throw e;
    }
  }

  protected async check(native: RedisSearchClient): Promise<void> {
    await this._answered('PING', () => native.ping());
  }

  /**
   * Only an index made by an engine (JSON documents under the prefix of its name) is one; another
   * of the same name is never taken for one, nor dropped with its keys.
   */
  protected async existsIndex(native: RedisSearchClient, index: string): Promise<boolean> {
    const names = await this._send<string[]>(native, ['FT._LIST']);
    const isOwn = names.includes(this._indexOf(index)) && (await this._isOwn(native, index));
    if (isOwn) {
      this._known.add(index);
    } else {
      this._known.delete(index);
    }
    return isOwn;
  }

  protected async makeIndex(
    native: RedisSearchClient,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    const name = this._indexOf(index);
    const language = this._languageNameOf(shape);
    try {
      await this._send(native, [
        'FT.CREATE',
        name,
        'ON',
        'JSON',
        'PREFIX',
        '1',
        `${name}:`,
        ...(language === undefined ? [] : ['LANGUAGE', language]),
        'STOPWORDS',
        '0',
        'SCHEMA',
        ...this._attributeOf('id', { type: 'keyword', isArray: false, weight: 1 }),
        ...Object.entries(shape.fields).flatMap(([n, f]) => this._attributeOf(n, f)),
      ]);
    } catch (e) {
      if (!/index already exists/i.test(e instanceof Error ? e.message : '')) {
        throw e;
      }
      // Made by another process meanwhile, or an index of the application.
      if (!(await this._isOwn(native, index))) {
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
    await this._waitScanned(native, index);
    this._known.add(index);
  }

  protected async updateIndex(
    native: RedisSearchClient,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    const name = this._indexOf(index);
    const info = await this._send<InfoReply>(native, ['FT.INFO', name]);
    const known = new Map(
      (info.attributes ?? []).map((a) => [String(a['attribute']), String(a['type'])]),
    );
    const added: string[] = [];
    for (const [field, spec] of Object.entries(shape.fields)) {
      const type = known.get(field);
      if (type === undefined) {
        added.push(...this._attributeOf(field, spec));
      } else if (type !== this._typeOf(spec)) {
        throw new SearchQueryError({
          connection: this.name,
          driver: this.tech,
          op: 'ensure-index',
          index,
          field,
          reason: 'field-type-changed',
        });
      } else if (spec.type === 'text') {
        this._checkLanguage(index, field, spec, info);
      }
    }
    if (added.length > 0) {
      await this._send(native, ['FT.ALTER', name, 'SCHEMA', 'ADD', ...added]);
      await this._waitScanned(native, index);
    }
    this._known.add(index);
  }

  protected async removeIndex(native: RedisSearchClient, index: string): Promise<void> {
    this._known.delete(index);
    // DD deletes the documents of the index too, which takes as long as there are documents: only
    // the time limit of the call holds for it.
    await native.sendCommand(['FT.DROPINDEX', this._indexOf(index), 'DD']);
  }

  protected async upsertDocuments(
    native: RedisSearchClient,
    index: string,
    documents: readonly SearchDocument[],
  ): Promise<void> {
    await this._assertMade(native, index, 'upsert');
    const multi = native.multi();
    for (const document of documents) {
      multi.addCommand([
        'JSON.SET',
        this._keyOf(index, document.id),
        '$',
        JSON.stringify(document),
      ]);
    }
    await this._answered('MULTI', () => multi.exec());
  }

  protected async fetchDocuments(
    native: RedisSearchClient,
    index: string,
    ids: readonly string[],
  ): Promise<SearchDocument[]> {
    await this._assertMade(native, index, 'get');
    return this._documentsOf(native, index, ids);
  }

  protected async deleteDocuments(
    native: RedisSearchClient,
    index: string,
    ids: readonly string[],
  ): Promise<void> {
    await this._assertMade(native, index, 'delete');
    await this._answered('DEL', () => native.del(ids.map((i) => this._keyOf(index, i))));
  }

  protected async countDocuments(native: RedisSearchClient, index: string): Promise<number> {
    return this._totalOf(native, index, '*');
  }

  protected async searchDocuments(
    native: RedisSearchClient,
    index: string,
    query: SearchQuery,
  ): Promise<SearchPage> {
    const texts = Object.entries(query.shape.fields)
      .filter(([, f]) => f.type === 'text')
      .map(([n]) => n);
    if (query.query !== '' && texts.length === 0) {
      // Nothing is searched; still fail on a missing index.
      await this._totalOf(native, index, '*');
      return { items: [], total: 0 };
    }
    const parts = [
      ...this._textOf(query.query, texts, query.shape),
      ...query.where.map((f) =>
        this.foldFilter(f, {
          leaf: (c) => this._conditionOf(c),
          and: (items) => `(${items.join(' ')})`,
          or: (items) => `(${items.join(' | ')})`,
        }),
      ),
    ];
    const where = parts.length === 0 ? '*' : parts.join(' ');
    const name = this._indexOf(index);
    const facets =
      query.facets.length === 0 ? {} : { facets: await this._facetsOf(native, name, where, query) };
    if (query.orderBy.length === 0) {
      // Relevance: FT.SEARCH orders by score and gives the documents.
      const reply = await this._query(native, [
        'FT.SEARCH',
        name,
        where,
        'RETURN',
        '1',
        '$',
        'LIMIT',
        String(query.offset),
        String(query.limit),
        'DIALECT',
        DIALECT,
      ]);
      return {
        items: reply.results.flatMap((r) => {
          const json = r.extra_attributes?.['$'];
          return json === undefined ? [] : [JSON.parse(json) as SearchDocument];
        }),
        total: reply.total_results,
        ...facets,
      };
    }
    // FT.SEARCH sorts by one key; FT.AGGREGATE by all of them, giving the ids (the last key).
    const [reply, total] = await Promise.all([
      this._query(native, [
        'FT.AGGREGATE',
        name,
        where,
        'SORTBY',
        String(query.orderBy.length * 2),
        ...query.orderBy.flatMap((o) => [`@${o.name}`, o.direction.toUpperCase()]),
        'LIMIT',
        String(query.offset),
        String(query.limit),
        'DIALECT',
        DIALECT,
      ]),
      this._totalOf(native, index, where),
    ]);
    const ids = reply.results.flatMap((r) => {
      const id = r.extra_attributes?.['id'];
      return id === undefined ? [] : [id];
    });
    return {
      items: ids.length === 0 ? [] : await this._documentsOf(native, index, ids),
      total,
      ...facets,
    };
  }

  /**
   * The counts of the facets over the matches: an FT.AGGREGATE per facet, grouped by the field (a
   * TAG of an array groups by each of its values), the most frequent first.
   */
  private async _facetsOf(
    native: RedisSearchClient,
    name: string,
    where: string,
    query: SearchQuery,
  ): Promise<SearchFacets> {
    const counted = await Promise.all(
      query.facets.map(async (f) => {
        if (query.shape.fields[f]?.isArray === true) {
          return [f, await this._arrayFacetOf(native, name, where, f)] as const;
        }
        const reply = await this._query(native, [
          'FT.AGGREGATE',
          name,
          where,
          'GROUPBY',
          '1',
          `@${f}`,
          'REDUCE',
          'COUNT',
          '0',
          'AS',
          'n',
          'SORTBY',
          '4',
          '@n',
          'DESC',
          `@${f}`,
          'ASC',
          'LIMIT',
          '0',
          String(SEARCH_FACET_VALUES),
          'DIALECT',
          DIALECT,
        ]);
        // A map, not an object: a value may be named `__proto__`.
        const counts = new Map<string, number>();
        for (const row of reply.results) {
          const value = row.extra_attributes?.[f];
          if (value !== undefined && value !== '') {
            // A boolean is kept as the TAG 1 or 0.
            const key =
              query.shape.fields[f]?.type === 'boolean'
                ? String(value === '1' || value === 'true')
                : value;
            counts.set(key, Number(row.extra_attributes?.['n'] ?? 0));
          }
        }
        return [f, Object.fromEntries(counts)] as const;
      }),
    );
    return Object.fromEntries(counted);
  }

  /**
   * The counts of an array field: GROUPBY takes only the first value of an array, so every value
   * of the field (`FT.TAGVALS`) is counted on its own over the matches.
   */
  private async _arrayFacetOf(
    native: RedisSearchClient,
    name: string,
    where: string,
    field: string,
  ): Promise<Record<string, number>> {
    const tags = await this._send<string[]>(native, ['FT.TAGVALS', name, field]);
    // A field may have many values: they are counted a few at a time, never all at once, and a
    // call that ran out of its time sends no more.
    const counts: (readonly [string, number])[] = [];
    for (let start = 0; start < tags.length; start += FACET_CONCURRENCY) {
      if (this.callSignal?.aborted === true) {
        throw new SearchTimeoutError({
          connection: this.name,
          driver: this.tech,
          op: 'search',
          reason: 'facets',
        });
      }
      const part = tags.slice(start, start + FACET_CONCURRENCY);
      counts.push(...(await this._countTags(native, name, where, field, part)));
    }
    return Object.fromEntries(counts.filter(([, n]) => n > 0));
  }

  /** The number of matches of each tag value of an array field. */
  private _countTags(
    native: RedisSearchClient,
    name: string,
    where: string,
    field: string,
    tags: readonly string[],
  ): Promise<(readonly [string, number])[]> {
    return Promise.all(
      tags.map(async (tag) => {
        const scoped = `${where === '*' ? '' : `${where} `}@${field}:{${this._tagOf(tag)}}`;
        const reply = await this._query(native, [
          'FT.SEARCH',
          name,
          scoped,
          'LIMIT',
          '0',
          '0',
          'DIALECT',
          DIALECT,
        ]);
        return [tag, reply.total_results] as const;
      }),
    );
  }

  /**
   * Runs FT.SEARCH or FT.AGGREGATE. The query engine cuts a query that runs past its
   * `search-timeout` and, by its default `search-on-timeout return`, answers the part it found with
   * a warning; that is a short result presented as complete, so it fails instead.
   * @throws {SearchTimeoutError} when the engine cut the result.
   */
  private async _query(native: RedisSearchClient, args: readonly string[]): Promise<SearchReply> {
    const reply = await this._send<SearchReply>(native, [...args]);
    const warning = (reply.warning ?? []).map(String).find((w) => /timeout/i.test(w));
    if (warning !== undefined) {
      throw new SearchTimeoutError({
        connection: this.name,
        driver: this.tech,
        op: args[0] ?? 'search',
        reason: 'partial-result',
        warning,
      });
    }
    return reply;
  }

  /** Reads the record's string key; Redis answers every read with the latest write. */
  protected override async readRecord(
    native: RedisSearchClient,
    key: string,
  ): Promise<string | undefined> {
    const value = await this._send<string | null>(native, ['GET', this._recordKeyOf(key)]);
    return value ?? undefined;
  }

  /**
   * Writes a record atomically: a create is `SET NX`, which only one taker of a key wins; a change
   * or a removal runs `COMPARE_AND_SET`, a Lua script Redis runs as one command, so no other write
   * comes between its read and its write.
   */
  protected override async writeRecordIf(
    native: RedisSearchClient,
    key: string,
    expected: string | undefined,
    next: string | undefined,
  ): Promise<boolean> {
    const name = this._recordKeyOf(key);
    if (expected === undefined) {
      if (next === undefined) {
        return (await this._send<number>(native, ['EXISTS', name])) === 0;
      }
      return (await this._send<string | null>(native, ['SET', name, next, 'NX'])) !== null;
    }
    const written = await this._send<number>(native, [
      'EVAL',
      COMPARE_AND_SET,
      '1',
      name,
      expected,
      ...(next === undefined ? [] : [next]),
    ]);
    return written === 1;
  }

  private _send<T = unknown>(native: RedisSearchClient, args: readonly string[]): Promise<T> {
    return this._answered(args[0] ?? '', () => native.sendCommand<T>([...args]));
  }

  /**
   * Bounds the wait for the answer of a command (`commandTimeoutMs`): node-redis waits for one as
   * long as its socket lives, about 15 minutes for a server lost without a reset. Redis may still
   * run a command that was given up.
   * @throws {SearchTimeoutError} `no-answer`.
   */
  private async _answered<T>(command: string, work: () => Promise<T>): Promise<T> {
    const timeoutMs = this.resolved().commandTimeoutMs ?? SEARCH_REDIS_COMMAND_TIMEOUT_MS;
    if (timeoutMs <= 0) {
      return work();
    }
    const expired = Promise.withResolvers<never>();
    const timer = setTimeout(() => {
      this._probe();
      expired.reject(
        new SearchTimeoutError({
          connection: this.name,
          driver: this.tech,
          op: command,
          reason: 'no-answer',
          timeoutMs,
        }),
      );
    }, timeoutMs);
    try {
      return await Promise.race([work(), expired.promise]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Sends a command of the cache connection itself: when it gets no answer in its time either, the
   * connection replaces its client (`clientOf` reads the new one).
   */
  private _probe(): void {
    this.connection?.get('leyyo_probe').catch(() => undefined);
  }

  protected errorClassOf(e: unknown): SearchErrorClass | undefined {
    // The connection is one of `@leyyo/cache-redis`, whose connect fails with an error of the
    // cache; the error of node-redis below it says what happened.
    const isCache =
      e instanceof CacheUnavailableError ||
      e instanceof CacheServerError ||
      e instanceof CacheQuotaError;
    // One classification of node-redis's failures for every driver on Redis (@leyyo/util-redis).
    const cls = redisErrors.classOf<SearchErrorClass>(isCache ? (e.$causes[0] ?? e) : e, {
      authentication: SearchAuthenticationError,
      quota: SearchQuotaError,
      query: SearchQueryError,
      timeout: SearchTimeoutError,
      unavailable: SearchUnavailableError,
    });
    return cls ?? (isCache ? SearchUnavailableError : undefined);
  }

  /** The query engine index of an index. */
  private _indexOf(index: string): string {
    return `${this.resolved().keyPrefix ?? 'search:'}${index}`;
  }

  /** The key of a record, beside the indexes under the key prefix. */
  private _recordKeyOf(key: string): string {
    return `${this.resolved().keyPrefix ?? 'search:'}${RECORDS}:${key}`;
  }

  /** The key of a document. */
  private _keyOf(index: string, id: string): string {
    return `${this._indexOf(index)}:${id}`;
  }

  /**
   * Fails when the index was not made: Redis writes and reads keys without one.
   * @throws {SearchQueryError} when the index does not exist.
   */
  private async _assertMade(native: RedisSearchClient, index: string, op: string): Promise<void> {
    if (this._known.has(index) || (await this.existsIndex(native, index))) {
      return;
    }
    throw new SearchQueryError({
      connection: this.name,
      driver: this.tech,
      op,
      index,
      reason: 'no-index',
    });
  }

  /** The documents of the ids that exist, in the order of the ids. */
  private async _documentsOf(
    native: RedisSearchClient,
    index: string,
    ids: readonly string[],
  ): Promise<SearchDocument[]> {
    const values = await native.sendCommand<(string | null)[]>([
      'JSON.MGET',
      ...ids.map((i) => this._keyOf(index, i)),
      '$',
    ]);
    return values.flatMap((v) => {
      if (v === null) {
        return [];
      }
      // A JSONPath reply is the array of its matches: the document alone.
      const [document] = JSON.parse(v) as SearchDocument[];
      return document === undefined ? [] : [document];
    });
  }

  /** The number of documents a query matches. */
  private async _totalOf(native: RedisSearchClient, index: string, where: string): Promise<number> {
    const reply = await this._query(native, [
      'FT.SEARCH',
      this._indexOf(index),
      where,
      'LIMIT',
      '0',
      '0',
      'DIALECT',
      DIALECT,
    ]);
    return reply.total_results;
  }

  /** The type of the attribute of a field. */
  private _typeOf(field: SearchField): string {
    switch (field.type) {
      case 'text':
        return 'TEXT';
      case 'keyword':
      case 'boolean':
        return 'TAG';
      case 'number':
      case 'date':
        return 'NUMERIC';
    }
  }

  /** Whether an index that exists was made by an engine: JSON documents under its own prefix. */
  private async _isOwn(native: RedisSearchClient, index: string): Promise<boolean> {
    const name = this._indexOf(index);
    const { index_definition: definition } = await this._send<InfoReply>(native, ['FT.INFO', name]);
    const prefixes = definition?.prefixes ?? [];
    return definition?.key_type === 'JSON' && prefixes.length === 1 && prefixes[0] === `${name}:`;
  }

  /** Warns of a text field whose stemmer is not the one of the spec: Redis never changes it. */
  private _checkLanguage(index: string, field: string, spec: SearchField, info: InfoReply): void {
    const attribute = info.attributes?.find((a) => a['attribute'] === field);
    const flags: unknown = attribute?.['flags'];
    const isStemmed = !(Array.isArray(flags) && flags.includes('NOSTEM'));
    const kept = isStemmed ? (info.index_definition?.default_language ?? 'english') : undefined;
    const wanted = spec.language === undefined ? undefined : LANGUAGES[spec.language];
    if (kept !== wanted) {
      this.warnKeptLanguage(index, field, spec.language, kept);
    }
  }

  /**
   * Waits until the engine has scanned the keys for a new or altered index (`indexing` of FT.INFO
   * is `0`). `FT.CREATE` and `FT.ALTER` answer before that scan, which runs in the background and
   * indexes the documents of the prefix again; a search that runs meanwhile may miss a document,
   * also one written after the index was made (seen on Redis 8.10 with filled keyspace: an empty
   * answer without a warning).
   * @throws {SearchTimeoutError} when the call ran out of its time first; the index exists then.
   */
  private async _waitScanned(native: RedisSearchClient, index: string): Promise<void> {
    const name = this._indexOf(index);
    for (;;) {
      const info = await this._send<InfoReply>(native, ['FT.INFO', name]);
      if (Number(info.indexing) !== 1) {
        return;
      }
      if (this.callSignal?.aborted === true) {
        throw new SearchTimeoutError({
          connection: this.name,
          driver: this.tech,
          op: 'ensure-index',
          index,
          reason: 'not-ready',
        });
      }
      await new Promise((resolve) => setTimeout(resolve, SCAN_POLL_MS));
    }
  }

  /** The `LANGUAGE` of the text fields of a shape (one per index), if any. */
  private _languageNameOf(shape: SearchIndexShape): string | undefined {
    const language = Object.values(shape.fields).find((f) => f.language !== undefined)?.language;
    return language === undefined ? undefined : LANGUAGES[language];
  }

  /** The schema arguments of a field. */
  private _attributeOf(name: string, field: SearchField): string[] {
    const path = field.isArray ? `$.${name}[*]` : `$.${name}`;
    const sortable = field.isArray ? [] : ['SORTABLE', 'UNF'];
    switch (field.type) {
      // INDEXMISSING (Redis 7.4+): `ismissing()` finds the documents without the field.
      case 'text':
        // Without a language words are matched as they are: no stemming, no stop words (the index
        // has none); with one they are stemmed by the `LANGUAGE` of the index.
        return [
          path,
          'AS',
          name,
          'TEXT',
          ...(field.language === undefined ? ['NOSTEM'] : []),
          ...(field.weight === 1 ? [] : ['WEIGHT', String(field.weight)]),
          'INDEXMISSING',
        ];
      case 'keyword':
        // The suffix trie serves `contains` and `matches`.
        return [
          path,
          'AS',
          name,
          'TAG',
          'SEPARATOR',
          SEPARATOR,
          'CASESENSITIVE',
          'WITHSUFFIXTRIE',
          'INDEXMISSING',
          ...sortable,
        ];
      case 'boolean':
        return [path, 'AS', name, 'TAG', 'INDEXMISSING'];
      case 'number':
      case 'date':
        return [
          path,
          'AS',
          name,
          'NUMERIC',
          'INDEXMISSING',
          ...(field.isArray ? [] : ['SORTABLE']),
        ];
    }
  }

  /**
   * The free text in the query syntax: every word, or one of its synonyms, in one of the text
   * fields, the last also as a prefix when it is long enough for the engine to expand it. With
   * typos every word and synonym is fuzzy too.
   */
  private _textOf(text: string, fields: readonly string[], shape: SearchIndexShape): string[] {
    const words = searchMatcher.words(text);
    if (text === '' || words.length === 0) {
      return [];
    }
    const terms = words.map((w, i) => {
      const alternatives = [
        ...new Set([w, ...shape.synonyms.filter((g) => g.includes(w)).flat()]),
      ].map((a) => (shape.typos === true ? this._fuzzyOf(a) : a));
      if (i === words.length - 1 && w.length >= MIN_PREFIX) {
        if (alternatives.length === 1 && alternatives[0] === w) {
          return `${w}*`;
        }
        alternatives.push(`${w}*`);
      }
      const joined = alternatives.join(' | ');
      return alternatives.length === 1 ? joined : `(${joined})`;
    });
    return [`@${fields.join('|')}:(${terms.join(' ')})`];
  }

  /** A word as a fuzzy term: 1 edit from 5 letters (`%word%`), 2 from 9 (`%%word%%`). */
  private _fuzzyOf(word: string): string {
    return word.length < 5 ? word : word.length < 9 ? `%${word}%` : `%%${word}%%`;
  }

  /** One clause in the query syntax. */
  private _conditionOf(clause: SearchClause): string {
    const { name, op, values, type } = clause;
    const field = `@${name}`;
    const isNumeric = type === 'number' || type === 'date';
    const one = (v: SearchScalar): string =>
      isNumeric ? `${field}:[${String(v)} ${String(v)}]` : `${field}:{${this._tagOf(v)}}`;
    const any = (): string =>
      isNumeric
        ? `(${values.map(one).join(' | ')})`
        : `${field}:{${values.map((v) => this._tagOf(v)).join(' | ')}}`;
    const [first = 0, second = 0] = values;
    switch (op) {
      case 'eq':
        return one(first);
      case 'not-eq':
        return `-${one(first)}`;
      case 'in':
      case 'intersects':
        return any();
      case 'not-in':
      case 'not-intersects':
        return `-${any()}`;
      case 'includes':
        return `(${values.map(one).join(' ')})`;
      case 'gt':
        return `${field}:[(${String(first)} +inf]`;
      case 'gte':
        return `${field}:[${String(first)} +inf]`;
      case 'lt':
        return `${field}:[-inf (${String(first)}]`;
      case 'lte':
        return `${field}:[-inf ${String(first)}]`;
      case 'between':
        return `${field}:[${String(first)} ${String(second)}]`;
      case 'starts':
        return `${field}:{${this._tagOf(first)}*}`;
      case 'contains':
        return `${field}:{*${this._tagOf(first)}*}`;
      // A wildcard pattern of `*` and `?`; its quote and backslashes are escaped.
      case 'matches':
        return `${field}:{w'${String(first).replace(WILDCARD_SPECIALS, (c) => `\\${c}`)}'}`;
      case 'null':
        return `ismissing(${field})`;
      case 'not-null':
        return `-ismissing(${field})`;
    }
  }

  /** A text or a boolean as a TAG value of a query, its special characters escaped. */
  private _tagOf(value: SearchScalar): string {
    return String(value).replace(TAG_SPECIALS, (c) => `\\${c}`);
  }
}
