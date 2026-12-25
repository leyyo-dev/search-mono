import { randomUUID } from 'node:crypto';
import { DeveloperError, type HookSet } from '@leyyo/core';
import { DocumentUnavailableError, documents } from '@leyyo/document';
import {
  DocumentCouchbase,
  type DocumentCouchbaseNative,
  type DocumentCouchbaseOptions,
} from '@leyyo/document-couchbase';
import { couchbase } from '@leyyo/document-couchbase/sdk';
import {
  SEARCH_FACET_VALUES,
  SearchAuthenticationError,
  SearchBase,
  type SearchClause,
  type SearchDocument,
  SearchEngineError,
  type SearchErrorClass,
  type SearchFacets,
  type SearchField,
  type SearchFilterOp,
  SearchFilterOpItems,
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
  type SearchWrite,
  SearchSetup,
  SearchTimeoutError,
  SearchUnavailableError,
} from '@leyyo/search';
import { SearchCouchbaseConfig, type SearchCouchbaseOptions } from './config/couchbase.config.ts';

/**
 * The library's own options of `.native(...)`: the SDK's connect options and the durability of
 * transactions, as `@leyyo/document-couchbase` takes them.
 */
export type SearchCouchbaseNative = DocumentCouchbaseNative;

/**
 * The setup of `SearchCouchbase`: `.configure(...)`, `.native(...)` with the SDK's connect options
 * for a store of its own, `.attach()`.
 */
export class SearchCouchbaseSetup extends SearchSetup<
  SearchCouchbase,
  SearchCouchbaseOptions,
  SearchCouchbaseOptions,
  SearchCouchbaseNative
> {}

/** A field of a type mapping of a search index. */
interface MappedField {
  readonly name: string;
  readonly type: string;
  readonly analyzer?: string;
  readonly index: boolean;
  readonly docvalues: boolean;
  readonly store: boolean;
  readonly include_in_all: boolean;
  readonly include_term_vectors: boolean;
}

/** A property of a type mapping. */
interface MappedProperty {
  readonly enabled: boolean;
  readonly dynamic: boolean;
  readonly fields: readonly MappedField[];
}

/** The parts of a search index definition the engine reads and writes. */
interface IndexParams {
  mapping: {
    types: Record<string, { properties: Record<string, MappedProperty> }>;
    analysis?: {
      analyzers?: Record<string, unknown>;
      token_maps?: Record<string, { tokens?: readonly string[] }>;
    };
  };
}

/** A row and the meta data of a search result, as far as the engine reads them. */
interface SearchReply {
  readonly rows: readonly { readonly id: string }[];
  readonly meta: {
    readonly metrics: { readonly total_rows?: number };
    /** The term facets asked for, by name. */
    readonly facets?: Readonly<
      Record<
        string,
        { readonly terms?: readonly { readonly term: string; readonly count: number }[] }
      >
    >;
  };
}

/** The analyzer of `text` fields: lowercase runs of letters and digits, like `searchMatcher`. */
const TEXT_ANALYZER = 'leyyo_words';

/** The languages of the Search service: its built-in analyzers have their codes as names. */
const LANGUAGES: readonly SearchLanguage[] = ['en', 'tr', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'ru'];

/** The shortest word that matches with one typo, and with two. */
const TYPO_LENGTHS = [4, 8] as const;

/** The errors of a call that ran out of time; the connection stays up. */
const TIMEOUT = [
  couchbase.TimeoutError,
  couchbase.AmbiguousTimeoutError,
  couchbase.UnambiguousTimeoutError,
];

/** The errors of a cluster that cannot be reached; the only ones that mark the connection down. */
const UNAVAILABLE = [
  couchbase.ServiceNotAvailableError,
  couchbase.RequestCanceledError,
  couchbase.ConnectionClosedError,
  couchbase.ClusterClosedError,
];

/**
 * A busy cluster: a rate limit, a quota, or a server that cannot take the request now (429); the
 * connection stays up. A failure the server reports (`InternalServerFailureError`) is
 * `SearchEngineError`, which leaves it up too.
 */
const QUOTA = [
  couchbase.RateLimitedError,
  couchbase.QuotaLimitedError,
  couchbase.TemporaryFailureError,
];

const QUERY = [
  couchbase.IndexNotFoundError,
  couchbase.CollectionNotFoundError,
  couchbase.ScopeNotFoundError,
  couchbase.BucketNotFoundError,
  couchbase.InvalidArgumentError,
  couchbase.ParsingFailureError,
  couchbase.FeatureNotAvailableError,
  couchbase.UnsupportedOperationError,
  couchbase.ValueTooLargeError,
];

/** The scope every bucket has. */
const DEFAULT_SCOPE = '_default';

/** The collection of the records (`getRecord`, `setRecordIf`), in the scope of the indexes. */
const RECORDS = 'leyyo_search_records';

/** A record's document: its value; the key is the document's key. */
interface StoredRecord {
  readonly value: string;
}

/**
 * The document that marks a new collection as the engine's own until its search index is there.
 * Couchbase counts every document of a collection as a match, so each search leaves it out.
 */
const MARK = 'leyyo:unfinished';

/** The mark of a collection: the value names the making, `cas` is of the document. */
interface CollectionMark {
  readonly making: string;
  readonly cas: couchbase.Cas;
}

/** The unused token map that names the making of a search index in its definition. */
const MAKING_MAP = 'leyyo_making';

/** How long Couchbase has to remove the search index of a dropped collection (it takes less than 2 s). */
const CLEANUP_MS = 5_000;

/** The answers of the Search service to a change of an index that is not there as it was read. */
const OUTDATED = ['index missing for update', 'CurrentIndexUUID'];

/** How long the engine waits between two tries of a new search index or collection. */
const RETRY_MS = 250;

/** How long the cluster manager has to list the scopes; the data service is asked after it. */
const SCOPES_TIMEOUT_MS = 5_000;

/**
 * A search engine on the Search service (FTS) of Couchbase, over a store of
 * `@leyyo/document-couchbase`: `SearchCouchbase.create().configure(SEARCH_COUCHBASE_CONFIG).attach()`
 * reads `SEARCH_COUCHBASE_*`, `.configure({ url, username, password, bucket })` takes the options.
 * At bootstrap it shares an attached `DocumentCouchbase` with the same parameters and
 * `.native(...)`, or opens one of its own, which it closes with itself. An index is a collection
 * of the store's scope (made with the scope when missing) named after it behind the prefix of the
 * engine (`search_` by default: `search_products`), with a search index of the same name on it; a
 * search index without the engine's analyzer and type mapping is never taken for an index, nor
 * dropped. A document is kept in the collection under its id, as it was given. Every write waits until
 * the search index has taken it in. A text field is analyzed by the analyzer of its language; a
 * query word is a `match` (fuzzy when typos are on) or one of its synonyms, boosted by the weight
 * of the field.
 */
export class SearchCouchbase extends SearchBase<couchbase.Scope, SearchCouchbaseOptions> {
  override readonly hasFacets: boolean = true;
  override readonly hasFieldWeights: boolean = true;
  override readonly hasSynonyms: boolean = true;
  override readonly hasTypoSettings: boolean = true;
  private readonly _library: SearchCouchbaseNative | undefined;
  private readonly _known = new Set<string>();
  /**
   * The store of `@leyyo/document-couchbase` behind each client it opened, its own or a shared one. A client that opened after
   * the timeout of connect stays here until `shut` closes it, so it never takes the live one's place.
   */
  private readonly _opened = new Map<
    couchbase.Scope,
    { readonly store: DocumentCouchbase; readonly isOwned: boolean }
  >();

  /** The setup of a Couchbase search engine. */
  static create(name?: string): SearchCouchbaseSetup {
    return new SearchCouchbaseSetup(
      name,
      (settings, n, library, hooks) => new SearchCouchbase(n, settings, library, hooks),
      SearchCouchbaseConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SearchSettings<SearchCouchbaseOptions, SearchCouchbaseOptions>,
    library: SearchCouchbaseNative | undefined,
    hooks: HookSet<SearchHook> | undefined,
  ) {
    super('couchbase', name, settings, library, hooks);
    this._library = library;
  }

  /** Every language of `SearchLanguage`: the Search service has a built-in analyzer for each. */
  override get languages(): readonly SearchLanguage[] {
    return LANGUAGES;
  }

  /** The store of `@leyyo/document-couchbase` it works on, its own or a shared one, once it is open. */
  get store(): DocumentCouchbase | undefined {
    return this.isConnected ? this._opened.get(this.native)?.store : undefined;
  }

  /**
   * Shares an attached Couchbase store with the same parameters, or opens one of its own, and gives
   * the scope of the indexes.
   * @throws {DeveloperError} `leyyo.search.ambiguous-share` when several attached stores match.
   */
  protected async open(): Promise<couchbase.Scope> {
    const setup = DocumentCouchbase.create(this.name).configure(this._serverOf());
    const own = (this._library === undefined ? setup : setup.native(this._library)).$leyyo.build();
    const attached = documents
      .list()
      .filter((d): d is DocumentCouchbase => d instanceof DocumentCouchbase);
    const shared = this.shareOf(own, attached, 'document');
    const store = shared ?? own;
    try {
      // A shared store may not be open yet when this engine starts first; opening it again is
      // nothing, and its own host closes it.
      await store.connect();
    } catch (e) {
      if (e instanceof DeveloperError) {
        throw e;
      }
      const cls =
        e instanceof DocumentUnavailableError ? SearchUnavailableError : SearchEngineError;
      throw cls.from(e, { connection: this.name, driver: this.tech, op: 'connect' });
    }
    const scope = store.connected.scope;
    try {
      await this.check(scope);
    } catch (e) {
      if (shared === undefined) {
        await own.close();
      }
      throw e;
    }
    this._opened.set(scope, { store, isOwned: shared === undefined });
    return scope;
  }

  protected async shut(native: couchbase.Scope): Promise<void> {
    // A late client of a shared connection is the live one's client too: it stays open.
    if (this.isConnected && this.native === native) {
      return;
    }
    const opened = this._opened.get(native);
    this._opened.delete(native);
    if (!this.isConnected) {
      this._known.clear();
    }
    if (opened?.isOwned === true) {
      await opened.store.close();
    }
  }

  protected async check(native: couchbase.Scope): Promise<void> {
    // A call to the Search service of the scope; a scope without indexes yet answers too.
    try {
      await native.searchIndexes().getAllIndexes();
    } catch (e) {
      if (!(
        e instanceof couchbase.ScopeNotFoundError || e instanceof couchbase.IndexNotFoundError
      )) {
        throw e;
      }
    }
  }

  /**
   * Only a search index made by an engine (with its analyzer and the type mapping of its
   * collection) is an index; another one of the same name is never taken for one, nor dropped.
   */
  protected async existsIndex(native: couchbase.Scope, index: string): Promise<boolean> {
    try {
      const found = await native.searchIndexes().getIndex(this._name(index));
      const params = found.params as Partial<IndexParams>;
      const isOwn =
        params.mapping?.types[this._typeOf(native, index)] !== undefined &&
        params.mapping.analysis?.analyzers?.[TEXT_ANALYZER] !== undefined;
      if (isOwn) {
        this._known.add(index);
      } else {
        this._known.delete(index);
      }
      return isOwn;
    } catch (e) {
      if (e instanceof couchbase.IndexNotFoundError || e instanceof couchbase.ScopeNotFoundError) {
        this._known.delete(index);
        return false;
      }
      throw e;
    }
  }

  protected async makeIndex(
    native: couchbase.Scope,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    const isNew = await this._ensureCollection(native, index, 'ensure-index');
    if (isNew) {
      await this._putMark(native, index);
    }
    if (
      !isNew &&
      (await this._hasDocuments(native, index)) &&
      (await this._findMark(native, index)) === undefined &&
      !(await this.existsIndex(native, index))
    ) {
      // A collection of the application: the engine marks its own until they have their index.
      throw this._refusalOf(index, 'not-a-search-index');
    }
    await this._bring(native, index, shape);
  }

  protected async updateIndex(
    native: couchbase.Scope,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    await this._bring(native, index, shape);
  }

  /**
   * Whether the engine made the collection of an index and never came to its search index: the
   * process died there, or another one is at it now.
   */
  protected override async isUnfinished(native: couchbase.Scope, index: string): Promise<boolean> {
    const { hasCollection } = await this._findCollection(native, this._name(index));
    return hasCollection && (await this._findMark(native, index)) !== undefined;
  }

  /**
   * Makes the search index or brings it to the shape, whatever another process does meanwhile: it
   * looks again after each change until the definition fits.
   *
   * After a drop that was cut off the old search index is still seen for a moment, until Couchbase
   * removes it. The mark of the new collection tells it from the new one, which names the mark; the
   * engine never drops a search index here that may be another process's new one.
   */
  private async _bring(
    native: couchbase.Scope,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    const until = Date.now() + this._waitMs();
    const staleUntil = Date.now() + CLEANUP_MS;
    const properties = this._propertiesOf(shape);
    let isChanged = false;
    for (;;) {
      // The mark first: an index read after it is the new one when it is gone.
      const isMade = await this._ensureCollection(native, index, 'ensure-index');
      let mark = isMade ? await this._putMark(native, index) : await this._findMark(native, index);
      const current = await this._findSearchIndex(native, index);
      const params = current?.params as IndexParams | undefined;
      const mapped = params?.mapping.types[this._typeOf(native, index)];
      if (current !== undefined && mapped === undefined) {
        throw this._refusalOf(index, 'not-an-index-of-leyyo');
      }
      const making = params?.mapping.analysis?.token_maps?.[MAKING_MAP]?.tokens?.[0];
      let isTried = false;
      if (current === undefined || mapped === undefined) {
        mark ??= await this._putMark(native, index);
        if (mark !== undefined) {
          isTried = await this._change(
            native,
            index,
            this._definitionOf(native, index, properties, mark.making),
          );
        }
      } else if (mark !== undefined && making !== mark.making) {
        // The search index of the collection that is gone. The fields a newer version gave it stay.
        for (const [field, property] of Object.entries(mapped.properties)) {
          properties[field] ??= property;
        }
        if (Date.now() >= staleUntil) {
          await this._dropSearchIndex(native, index);
        }
      } else if (this._merge(index, mapped.properties, properties)) {
        // The definition keeps its uuid, so the service changes this index and builds it again.
        isTried = await this._change(native, index, current);
      } else {
        if (mark !== undefined) {
          await this._removeMark(native, index, mark);
        }
        break;
      }
      isChanged = true;
      if (Date.now() >= until || this.callSignal?.aborted === true) {
        throw new SearchTimeoutError({
          connection: this.name,
          driver: this.tech,
          op: 'ensure-index',
          index,
          reason: 'not-ready',
        });
      }
      if (!isTried) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      }
    }
    if (isChanged) {
      await this._waitQueryable(native, index);
    }
    this._known.add(index);
  }

  /**
   * Adds the wanted properties to those of an index; `true` when one is new or changed.
   * @throws {SearchQueryError} `field-type-changed`.
   */
  private _merge(
    index: string,
    kept: Record<string, MappedProperty>,
    wantedOnes: Readonly<Record<string, MappedProperty>>,
  ): boolean {
    let isChanged = false;
    for (const [field, property] of Object.entries(wantedOnes)) {
      const known = kept[field]?.fields[0];
      const wanted = property.fields[0];
      if (known === undefined || this._isRetold(known, wanted)) {
        kept[field] = property;
        isChanged = true;
      } else if (known.type !== wanted?.type || known.analyzer !== wanted.analyzer) {
        throw this._refusalOf(index, 'field-type-changed', field);
      }
    }
    return isChanged;
  }

  private _refusalOf(index: string, reason: string, field?: string): SearchQueryError {
    return new SearchQueryError({
      connection: this.name,
      driver: this.tech,
      op: 'ensure-index',
      index,
      ...(field === undefined ? {} : { field }),
      reason,
    });
  }

  /** Sends a definition; `false` when another process or Couchbase changed the index meanwhile. */
  private async _change(
    native: couchbase.Scope,
    index: string,
    definition: couchbase.ISearchIndex,
  ): Promise<boolean> {
    try {
      // The Search service learns of a new collection after the data service: until then it refuses
      // the index, which is tried again.
      await this._retry(
        index,
        'ensure-index',
        () => native.searchIndexes().upsertIndex(definition),
        (e) => this._failureOf(e).includes("doesn't belong to scope"),
      );
      return true;
    } catch (e) {
      const failure = this._failureOf(e);
      if (e instanceof couchbase.IndexExistsError || OUTDATED.some((o) => failure.includes(o))) {
        return false;
      }
      throw e;
    }
  }

  /** The mark of a collection; `undefined` without one. */
  private async _findMark(
    native: couchbase.Scope,
    index: string,
  ): Promise<CollectionMark | undefined> {
    try {
      const found = await native.collection(this._name(index)).get(MARK);
      return { making: (found.content as { making: string }).making, cas: found.cas };
    } catch (e) {
      if (e instanceof couchbase.DocumentNotFoundError) {
        return undefined;
      }
      throw e;
    }
  }

  /** Marks a collection, or finds the mark another process gave it; `undefined`: gone again. */
  private async _putMark(
    native: couchbase.Scope,
    index: string,
  ): Promise<CollectionMark | undefined> {
    try {
      await native.collection(this._name(index)).insert(MARK, { making: randomUUID() });
    } catch (e) {
      if (!(e instanceof couchbase.DocumentExistsError)) {
        throw e;
      }
    }
    return this._findMark(native, index);
  }

  /** Removes a mark as it was read: never one another process gave since. */
  private async _removeMark(
    native: couchbase.Scope,
    index: string,
    { cas }: CollectionMark,
  ): Promise<void> {
    try {
      await native.collection(this._name(index)).remove(MARK, { cas });
    } catch (e) {
      if (!(
        e instanceof couchbase.DocumentNotFoundError || e instanceof couchbase.CasMismatchError
      )) {
        throw e;
      }
    }
  }

  /** The search index of an index; `undefined` when it is gone since `existsIndex` found it. */
  private async _findSearchIndex(
    native: couchbase.Scope,
    index: string,
  ): Promise<couchbase.ISearchIndex | undefined> {
    try {
      return await native.searchIndexes().getIndex(this._name(index));
    } catch (e) {
      if (e instanceof couchbase.IndexNotFoundError) {
        return undefined;
      }
      throw e;
    }
  }

  protected async removeIndex(native: couchbase.Scope, index: string): Promise<void> {
    this._known.delete(index);
    // The collection first: Couchbase then removes its search index itself within seconds. A drop
    // cut off between the two so leaves nothing, or an index that the next drop still knows as its
    // own; a collection without its index could not be told from one of the application.
    try {
      await native.bucket.collections().dropCollection(this._name(index), native.name);
    } catch (e) {
      if (!(e instanceof couchbase.CollectionNotFoundError)) {
        throw e;
      }
    }
    await this._dropSearchIndex(native, index);
  }

  /** Drops the search index of an index, not its collection; one that is gone is fine. */
  private async _dropSearchIndex(native: couchbase.Scope, index: string): Promise<void> {
    try {
      await native.searchIndexes().dropIndex(this._name(index));
    } catch (e) {
      // The second one: Couchbase's own clean-up of a dropped collection was faster.
      if (
        !(e instanceof couchbase.IndexNotFoundError) &&
        !this._failureOf(e).includes('index to delete missing')
      ) {
        throw e;
      }
    }
  }

  protected async upsertDocuments(
    native: couchbase.Scope,
    index: string,
    documents: readonly SearchDocument[],
    _shape: SearchIndexShape,
    write: SearchWrite,
  ): Promise<void> {
    await this._assertMade(native, index, 'upsert');
    const collection = native.collection(this._name(index));
    const results = await Promise.all(documents.map((d) => collection.upsert(d.id, d)));
    if (write.isWaiting) {
      await this._waitIndexed(native, index, results);
    }
  }

  protected async fetchDocuments(
    native: couchbase.Scope,
    index: string,
    ids: readonly string[],
  ): Promise<SearchDocument[]> {
    await this._assertMade(native, index, 'get');
    return this._documentsOf(native, index, ids);
  }

  protected async deleteDocuments(
    native: couchbase.Scope,
    index: string,
    ids: readonly string[],
    write: SearchWrite,
  ): Promise<void> {
    await this._assertMade(native, index, 'delete');
    const collection = native.collection(this._name(index));
    const results = await Promise.all(
      ids.map(async (i) => {
        try {
          return [await collection.remove(i)];
        } catch (e) {
          if (e instanceof couchbase.DocumentNotFoundError) {
            return [];
          }
          throw e;
        }
      }),
    );
    if (write.isWaiting) {
      await this._waitIndexed(native, index, results.flat());
    }
  }

  protected async countDocuments(native: couchbase.Scope, index: string): Promise<number> {
    const reply = await this._search(native, index, couchbase.SearchQuery.matchAll(), {
      limit: 0,
    });
    return reply.meta.metrics.total_rows ?? 0;
  }

  protected async searchDocuments(
    native: couchbase.Scope,
    index: string,
    query: SearchQuery,
  ): Promise<SearchPage> {
    const texts = Object.entries(query.shape.fields).filter(([, f]) => f.type === 'text');
    if (query.query !== '' && texts.length === 0) {
      // Nothing is searched; still fail on a missing index.
      await this.countDocuments(native, index);
      return { items: [], total: 0 };
    }
    const must: couchbase.SearchQuery[] = [
      ...this._textOf(query.query, query.shape, texts),
      ...query.where.map((f) =>
        this.foldFilter<couchbase.SearchQuery>(f, {
          leaf: (c) => this._leafOf(c),
          and: (parts) => couchbase.SearchQuery.conjuncts(...parts),
          or: (parts) => couchbase.SearchQuery.disjuncts(...parts),
        }),
      ),
    ];
    const search =
      must.length === 0
        ? couchbase.SearchQuery.matchAll()
        : must.length === 1 && must[0] !== undefined
          ? must[0]
          : couchbase.SearchQuery.conjuncts(...must);
    const reply = await this._search(native, index, search, {
      skip: query.offset,
      limit: query.limit,
      ...(query.facets.length === 0
        ? {}
        : {
            facets: Object.fromEntries(
              query.facets.map((f) => [f, couchbase.SearchFacet.term(f, SEARCH_FACET_VALUES)]),
            ),
          }),
      ...(query.orderBy.length === 0
        ? {}
        : {
            sort: query.orderBy.map((o) => {
              const field = o.name === 'id' ? undefined : query.shape.fields[o.name];
              return couchbase.SearchSort.field(o.name)
                .type(field?.type === 'number' || field?.type === 'date' ? 'number' : 'string')
                .descending(o.direction === 'desc');
            }),
          }),
    });
    const ids = reply.rows.map((r) => r.id);
    return {
      items: ids.length === 0 ? [] : await this._documentsOf(native, index, ids),
      total: reply.meta.metrics.total_rows ?? 0,
      ...(query.facets.length === 0 ? {} : { facets: this._facetsOf(query, reply) }),
    };
  }

  /** The counts of the term facets of a reply; a boolean is indexed as `T` or `F`. */
  private _facetsOf(query: SearchQuery, reply: SearchReply): SearchFacets {
    return Object.fromEntries(
      query.facets.map((f) => {
        const isBoolean = query.shape.fields[f]?.type === 'boolean';
        return [
          f,
          Object.fromEntries(
            (reply.meta.facets?.[f]?.terms ?? []).map((t) => [
              isBoolean ? String(t.term === 'T' || t.term === 'true') : t.term,
              t.count,
            ]),
          ),
        ];
      }),
    );
  }

  /** Makes the collection of the records in the scope when it is missing, as an index's is made. */
  protected override async prepareRecords(native: couchbase.Scope): Promise<void> {
    await this._ensureCollection(native, RECORDS, 'prepare-records');
  }

  /** Reads the record by its key from the data service, which always has the latest write. */
  protected override async readRecord(
    native: couchbase.Scope,
    key: string,
  ): Promise<string | undefined> {
    try {
      return ((await native.collection(this._name(RECORDS)).get(key)).content as StoredRecord)
        .value;
    } catch (e) {
      if (e instanceof couchbase.DocumentNotFoundError) {
        return undefined;
      }
      throw e;
    }
  }

  /**
   * Writes a record with the atomic operations of the data service: a create is `insert`, which
   * only one taker of a key wins (the others get `DocumentExistsError`); a change or a removal reads
   * the document with its CAS and `replace`s or `remove`s it with that CAS, which the server
   * refuses (`CasMismatchError`, `DocumentNotFoundError`) when another write came in between.
   */
  protected override async writeRecordIf(
    native: couchbase.Scope,
    key: string,
    expected: string | undefined,
    next: string | undefined,
  ): Promise<boolean> {
    const collection = native.collection(this._name(RECORDS));
    try {
      if (expected === undefined) {
        if (next === undefined) {
          return !(await collection.exists(key)).exists;
        }
        await collection.insert(key, { value: next } satisfies StoredRecord);
        return true;
      }
      const current = await collection.get(key);
      if ((current.content as StoredRecord).value !== expected) {
        return false;
      }
      if (next === undefined) {
        await collection.remove(key, { cas: current.cas });
      } else {
        await collection.replace(key, { value: next } satisfies StoredRecord, { cas: current.cas });
      }
      return true;
    } catch (e) {
      if (
        e instanceof couchbase.DocumentExistsError ||
        e instanceof couchbase.CasMismatchError ||
        e instanceof couchbase.DocumentNotFoundError
      ) {
        return false;
      }
      throw e;
    }
  }

  /**
   * Makes the collection of an index or of the records in the store's scope (and the scope) when it
   * is missing, and waits until it takes requests. One that is there needs no right to make it.
   * @returns Whether this call made the collection.
   */
  private async _ensureCollection(
    native: couchbase.Scope,
    index: string,
    op: string,
  ): Promise<boolean> {
    const name = this._name(index);
    const manager = native.bucket.collections();
    const found = await this._findCollection(native, name);
    let isNew = false;
    // The default scope always exists, and Couchbase refuses to create it.
    if (!found.hasScope && native.name !== DEFAULT_SCOPE) {
      try {
        await manager.createScope(native.name);
      } catch (e) {
        if (!(e instanceof couchbase.ScopeExistsError)) {
          throw e;
        }
      }
    }
    if (!found.hasCollection) {
      try {
        await manager.createCollection(name, native.name);
        isNew = true;
      } catch (e) {
        if (!(e instanceof couchbase.CollectionExistsError)) {
          throw e;
        }
      }
    }
    // A new collection takes requests after a moment.
    await this._retry(index, op, () => native.collection(name).exists('leyyo_probe'));
    return isNew;
  }

  /**
   * Whether the store's scope and a collection of it exist. A user that may only read, write and
   * search may not list the scopes; the data service, which knows a new state a moment later, then
   * tells it.
   */
  private async _findCollection(
    native: couchbase.Scope,
    name: string,
  ): Promise<{ readonly hasScope: boolean; readonly hasCollection: boolean }> {
    try {
      const scopes = await native.bucket.collections().getAllScopes({ timeout: SCOPES_TIMEOUT_MS });
      const scope = scopes.find((s) => s.name === native.name);
      return {
        hasScope: scope !== undefined,
        hasCollection: scope?.collections.some((c) => c.name === name) === true,
      };
    } catch {
      try {
        await native.collection(name).exists('leyyo_probe');
      } catch (e) {
        // The SDK asks for an unknown collection until its time is over, and says so.
        const { context } = e as { context?: { retry_reasons?: readonly string[] } };
        if (
          context?.retry_reasons?.includes('key_value_collection_outdated') === true ||
          e instanceof couchbase.CollectionNotFoundError ||
          e instanceof couchbase.ScopeNotFoundError
        ) {
          return { hasScope: false, hasCollection: false };
        }
        throw e;
      }
      return { hasScope: true, hasCollection: true };
    }
  }

  /** Whether the collection of an index holds a document. */
  private async _hasDocuments(native: couchbase.Scope, index: string): Promise<boolean> {
    const found = await native
      .collection(this._name(index))
      .scan(new couchbase.SamplingScan(1), { idsOnly: true });
    return found.length > 0;
  }

  protected errorClassOf(e: unknown): SearchErrorClass | undefined {
    if (e instanceof couchbase.AuthenticationFailureError) {
      return SearchAuthenticationError;
    }
    if (QUOTA.some((c) => e instanceof c)) {
      return SearchQuotaError;
    }
    if (QUERY.some((c) => e instanceof c)) {
      return SearchQueryError;
    }
    if (TIMEOUT.some((c) => e instanceof c)) {
      return SearchTimeoutError;
    }
    return UNAVAILABLE.some((c) => e instanceof c) || e instanceof DocumentUnavailableError
      ? SearchUnavailableError
      : undefined;
  }

  /** The name of a type mapping: the collection of the index in its scope. */
  private _typeOf(native: couchbase.Scope, index: string): string {
    return `${native.name}.${this._name(index)}`;
  }

  /**
   * The name of the collection and the search index of an index (or of the records' collection):
   * the name after the prefix of the engine, `search_` by default, so it never takes the name of a
   * collection of the application.
   */
  private _name(index: string): string {
    return this.prefixedName(this.resolved().prefix, index);
  }

  /** The type mapping properties of the fields of a shape, `id` among them. */
  private _propertiesOf(shape: SearchIndexShape): Record<string, MappedProperty> {
    const fields: [string, SearchField][] = [
      ['id', { type: 'keyword', isArray: false, weight: 1 }],
      ...Object.entries(shape.fields),
    ];
    return Object.fromEntries(
      fields.map(([name, field]) => [
        name,
        { enabled: true, dynamic: false, fields: [this._fieldOf(name, field)] },
      ]),
    );
  }

  /**
   * Whether a text field only changed its language: the index takes the new analyzer and is
   * built again.
   */
  private _isRetold(known: MappedField, wanted: MappedField | undefined): boolean {
    return (
      known.type === 'text' &&
      wanted?.type === 'text' &&
      known.analyzer !== 'keyword' &&
      wanted.analyzer !== 'keyword' &&
      known.analyzer !== wanted.analyzer
    );
  }

  /** The mapping of a field: what it is indexed as, and doc values for the fields sorted by. */
  private _fieldOf(name: string, field: SearchField): MappedField {
    const base = {
      name,
      index: true,
      store: false,
      include_in_all: false,
      include_term_vectors: false,
      docvalues: !field.isArray && field.type !== 'text' && field.type !== 'boolean',
    };
    switch (field.type) {
      case 'text':
        return { ...base, type: 'text', analyzer: field.language ?? TEXT_ANALYZER };
      case 'keyword':
        return { ...base, type: 'text', analyzer: 'keyword' };
      case 'number':
      case 'date':
        return { ...base, type: 'number' };
      case 'boolean':
        return { ...base, type: 'boolean' };
    }
  }

  /**
   * Fails when the index was not made: the collection may be missing, or not searched.
   * @throws {SearchQueryError} when the index does not exist.
   */
  private async _assertMade(native: couchbase.Scope, index: string, op: string): Promise<void> {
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
    native: couchbase.Scope,
    index: string,
    ids: readonly string[],
  ): Promise<SearchDocument[]> {
    const collection = native.collection(this._name(index));
    const found = await Promise.all(
      ids.map(async (i) => {
        try {
          return [(await collection.get(i)).content as SearchDocument];
        } catch (e) {
          if (e instanceof couchbase.DocumentNotFoundError) {
            return [];
          }
          throw e;
        }
      }),
    );
    return found.flat();
  }

  /** Runs a search on the index of the scope. */
  private async _search(
    native: couchbase.Scope,
    index: string,
    query: couchbase.SearchQuery,
    options: couchbase.SearchQueryOptions,
  ): Promise<SearchReply> {
    // The Search service gets the time left of the call, so it stops a search the caller gave up.
    const timeLeftMs = this.callTimeLeftMs;
    const result = await native.search(
      this._name(index),
      couchbase.SearchRequest.create(
        // The mark of an unfinished index is no match of any search.
        couchbase.SearchQuery.boolean()
          .must(couchbase.SearchQuery.conjuncts(query))
          .mustNot(couchbase.SearchQuery.disjuncts(couchbase.SearchQuery.docIds(MARK))),
      ),
      options.timeout !== undefined || timeLeftMs === undefined
        ? options
        : { ...options, timeout: timeLeftMs },
    );
    // The SDK types the meta data as an empty class; it carries the service's metrics.
    return result as unknown as SearchReply;
  }

  /**
   * Waits until the search index has taken in the mutations: a search at their sequence numbers.
   * The SDK's `consistentWith` names a scoped index by its short name, which the service ignores,
   * so the vectors are sent under its full name.
   */
  private async _waitIndexed(
    native: couchbase.Scope,
    index: string,
    results: readonly { readonly token?: couchbase.MutationToken | undefined }[],
  ): Promise<void> {
    const vector: Record<string, number> = {};
    for (const { token } of results) {
      if (token === undefined) {
        continue;
      }
      const data = token.toJSON() as {
        partition_id: number;
        partition_uuid: string;
        sequence_number: string;
      };
      const key = `${String(data.partition_id)}/${data.partition_uuid}`;
      vector[key] = Math.max(vector[key] ?? 0, Number(data.sequence_number));
    }
    if (Object.keys(vector).length === 0) {
      return;
    }
    // A search index whose definition just changed is built again: its old partitions close, and
    // a search on them fails until the new ones answer.
    await this._retry(
      index,
      'upsert',
      () =>
        this._search(native, index, couchbase.SearchQuery.matchNone(), {
          limit: 0,
          raw: {
            ctl: {
              timeout: this._waitMs(),
              consistency: {
                level: 'at_plus',
                vectors: { [`${native.bucket.name}.${native.name}.${this._name(index)}`]: vector },
              },
            },
          },
        }),
      (e) => this._failureOf(e).includes('bleve: close'),
    );
  }

  /**
   * Waits until a new or changed search index answers.
   * @throws {SearchTimeoutError} when it does not in time.
   */
  private async _waitQueryable(native: couchbase.Scope, index: string): Promise<void> {
    await this._retry(index, 'ensure-index', () =>
      this._search(native, index, couchbase.SearchQuery.matchAll(), { limit: 0 }),
    );
  }

  /**
   * Runs a call until it succeeds or the wait is over; an error `isRetried` refuses fails at once.
   * @throws {SearchTimeoutError} when it still fails then, the last error as its cause.
   */
  private async _retry(
    index: string,
    op: string,
    call: () => Promise<unknown>,
    isRetried: (e: unknown) => boolean = () => true,
  ): Promise<void> {
    const until = Date.now() + this._waitMs();
    for (;;) {
      try {
        await call();
        return;
      } catch (e) {
        if (!isRetried(e)) {
          throw e;
        }
        // A call that ran out of its time stops trying; its caller has its error already.
        if (Date.now() >= until || this.callSignal?.aborted === true) {
          throw SearchTimeoutError.from(e, {
            connection: this.name,
            driver: this.tech,
            op,
            index,
            reason: 'not-ready',
          });
        }
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      }
    }
  }

  /** How long the engine waits for the Search service. */
  private _waitMs(): number {
    return this.resolved().waitMs ?? 60_000;
  }

  /**
   * The free text: every word in one of the text fields, as a `match` (analyzed like the field,
   * fuzzy when typos are on), the last also as a prefix, or one of the other words of its synonym
   * groups. With different weights each field's queries are boosted by its weight.
   */
  private _textOf(
    text: string,
    shape: SearchIndexShape,
    fields: readonly (readonly [string, SearchField])[],
  ): couchbase.SearchQuery[] {
    if (text === '') {
      return [];
    }
    const isWeighted = new Set(fields.map(([, f]) => f.weight)).size > 1;
    const words = searchMatcher.words(text);
    return words.map((w, i) => {
      const synonyms = [...new Set(shape.synonyms.filter((g) => g.includes(w)).flat())].filter(
        (s) => s !== w,
      );
      const fuzziness = this._fuzzinessOf(w, shape);
      const parts = fields.flatMap(([name, field]) => {
        const boost = isWeighted ? field.weight : 1;
        const word = couchbase.SearchQuery.match(w).field(name).boost(boost);
        return [
          fuzziness === 0 ? word : word.fuzziness(fuzziness),
          ...(i === words.length - 1
            ? [couchbase.SearchQuery.prefix(w).field(name).boost(boost)]
            : []),
          ...synonyms.map((s) => couchbase.SearchQuery.match(s).field(name).boost(boost)),
        ];
      });
      return parts.length === 1 && parts[0] !== undefined
        ? parts[0]
        : couchbase.SearchQuery.disjuncts(...parts);
    });
  }

  /**
   * The fuzziness of a word: with typos on, one edit from 4 letters and two from 8; otherwise 0
   * (exact words, the Search service's default).
   */
  private _fuzzinessOf(word: string, shape: SearchIndexShape): number {
    return shape.typos === true ? TYPO_LENGTHS.filter((l) => word.length >= l).length : 0;
  }

  /** A clause as a query, and whether the documents it finds are left out. */
  /** A clause as a query of its own: a negation as every document but those it names. */
  private _leafOf(clause: SearchClause): couchbase.SearchQuery {
    const [isNegated, part] = this._conditionOf(clause);
    return isNegated
      ? couchbase.SearchQuery.boolean()
          .must(couchbase.SearchQuery.conjuncts(couchbase.SearchQuery.matchAll()))
          .mustNot(couchbase.SearchQuery.disjuncts(part))
      : part;
  }

  private _conditionOf(clause: SearchClause): [boolean, couchbase.SearchQuery] {
    const { name, op, values, type } = clause;
    const one = (v: SearchScalar): couchbase.SearchQuery => {
      if (typeof v === 'boolean') {
        return couchbase.SearchQuery.booleanField(v).field(name);
      }
      if (type === 'number' || type === 'date') {
        return couchbase.SearchQuery.numericRange()
          .field(name)
          .min(Number(v), true)
          .max(Number(v), true);
      }
      return couchbase.SearchQuery.term(String(v)).field(name);
    };
    const any = (): couchbase.SearchQuery => couchbase.SearchQuery.disjuncts(...values.map(one));
    const [first = 0, second = 0] = values.map(Number);
    const range = (): couchbase.NumericRangeSearchQuery =>
      couchbase.SearchQuery.numericRange().field(name);
    switch (op) {
      case 'eq':
        return [false, one(values[0] ?? '')];
      case 'not-eq':
        return [true, one(values[0] ?? '')];
      case 'in':
      case 'intersects':
        return [false, any()];
      case 'not-in':
      case 'not-intersects':
        return [true, any()];
      case 'includes':
        return [false, couchbase.SearchQuery.conjuncts(...values.map(one))];
      case 'gt':
        return [false, range().min(first, false)];
      case 'gte':
        return [false, range().min(first, true)];
      case 'lt':
        return [false, range().max(first, false)];
      case 'lte':
        return [false, range().max(first, true)];
      case 'between':
        return [false, range().min(first, true).max(second, true)];
      case 'starts':
        return [false, couchbase.SearchQuery.prefix(String(values[0])).field(name)];
      // A regular expression of the whole term, the value quoted: a wildcard query could not take
      // a literal `*` or `?`.
      case 'contains':
        return [
          false,
          couchbase.SearchQuery.regexp(`.*${this._literal(String(values[0]))}.*`).field(name),
        ];
      // A wildcard of `*` and `?` as it is: the search service escapes the other characters of a
      // regular expression itself, so escaping them here too would match a backslash.
      case 'matches':
        return [false, couchbase.SearchQuery.wildcard(String(values[0])).field(name)];
      // Not in filterOps: the full-text search has no query of a missing field.
      case 'null':
      case 'not-null':
        return [false, couchbase.SearchQuery.matchNone()];
    }
  }

  /** A text with the characters of a regular expression (Go's syntax) escaped, as `QuoteMeta` does. */
  private _literal(text: string): string {
    return text.replace(/[\\.+*?()|[\]{}^$]/g, '\\$&');
  }

  /** Every operator but `null` and `not-null`: the full-text search has no query of a missing field. */
  override get filterOps(): readonly SearchFilterOp[] {
    return SearchFilterOpItems.filter((o) => o !== 'null' && o !== 'not-null');
  }

  /** The definition of a new search index on the collection of an index. */
  private _definitionOf(
    native: couchbase.Scope,
    index: string,
    properties: Readonly<Record<string, MappedProperty>>,
    making: string,
  ): couchbase.ISearchIndex {
    return {
      name: this._name(index),
      type: 'fulltext-index',
      sourceType: 'gocbcore',
      sourceName: native.bucket.name,
      sourceUuid: '',
      sourceParams: {},
      planParams: { indexPartitions: 1 },
      params: {
        // No document field starts with `_`, so every document of the collection has this type.
        doc_config: { mode: 'scope.collection.type_field', type_field: '_type' },
        mapping: {
          default_mapping: { enabled: false, dynamic: false },
          default_analyzer: 'keyword',
          analysis: {
            token_maps: { [MAKING_MAP]: { type: 'custom', tokens: [making] } },
            tokenizers: { [TEXT_ANALYZER]: { type: 'regexp', regexp: '[\\p{L}\\p{N}]+' } },
            analyzers: {
              [TEXT_ANALYZER]: {
                type: 'custom',
                tokenizer: TEXT_ANALYZER,
                token_filters: ['to_lower'],
              },
            },
          },
          types: {
            [this._typeOf(native, index)]: {
              enabled: true,
              dynamic: false,
              properties,
            },
          },
        },
        store: { indexType: 'scorch' },
      },
    };
  }

  /**
   * The body of the Search service's answer to a call it refused or failed; empty for an error
   * without one. The class of the error is not asked: the SDK raises a 500 as
   * `InternalServerFailureError` and a 400 as `InvalidArgumentError`, and the service answers a
   * collection it has not learned of yet with a 400.
   */
  private _failureOf(e: unknown): string {
    if (!(e instanceof couchbase.CouchbaseError)) {
      return '';
    }
    const context: unknown = e.context;
    if (typeof context !== 'object' || context === null) {
      return '';
    }
    // Management calls name it `response_body`, searches `http_response_body`.
    const body =
      'response_body' in context
        ? context.response_body
        : 'http_response_body' in context
          ? context.http_response_body
          : undefined;
    return typeof body === 'string' ? body : '';
  }

  /** The connection parameters of the options: those of `@leyyo/document-couchbase` (`dsr.5.5`). */
  private _serverOf(): DocumentCouchbaseOptions {
    const o = this.resolved();
    return {
      url: o.url,
      username: o.username,
      password: o.password,
      bucket: o.bucket,
      scope: o.scope,
      scanLimit: o.scanLimit,
    };
  }
}
