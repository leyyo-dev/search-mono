import { DeveloperError, type HookSet } from '@leyyo/core';
import { DocumentUnavailableError, documents } from '@leyyo/document';
import {
  DocumentMongodb,
  type DocumentMongodbOptions,
  type DocumentMongodbSetup,
} from '@leyyo/document-mongodb';
import type { mongodb } from '@leyyo/document-mongodb/sdk';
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
  type SearchFilter,
  type SearchFilterOp,
  type SearchHook,
  type SearchIndexShape,
  type SearchLanguage,
  searchMatcher,
  type SearchPage,
  type SearchQuery,
  SearchQueryError,
  SearchQuotaError,
  type SearchSettings,
  type SearchWrite,
  SearchSetup,
  SearchTimeoutError,
  SearchUnavailableError,
  type SearchValue,
} from '@leyyo/search';
import { SearchMongoConfig, type SearchMongoOptions } from './config/mongo.config.ts';
import { mongoWildcard } from './wildcard.ts';

/** The library's own options of `.native(...)`: those of the MongoDB client. */
export type SearchMongoNative = Parameters<DocumentMongodbSetup['native']>[0];

/**
 * The setup of `SearchMongo`: `.configure(...)`, `.native(...)` with the options of the MongoDB
 * client for a store of its own, `.attach()`.
 */
export class SearchMongoSetup extends SearchSetup<
  SearchMongo,
  SearchMongoOptions,
  SearchMongoOptions,
  SearchMongoNative
> {}

/** The name of the Atlas Search index of every collection. */
const INDEX = 'search';

/** The field that marks the documents of one write, so it can wait until they are searchable. */
const STAMP = '_w';

/** How long a poll of the search index sleeps. */
const POLL_MS = 200;

/** The error code of MongoDB for an operation that outlived its `maxTimeMS`. */
const MAX_TIME_EXPIRED = 50;

/** Error codes of MongoDB for refused credentials or rights. */
const AUTH_CODES = new Set([13, 18]);

/** Error codes of MongoDB for a limit: memory, disk, a quota. */
const QUOTA_CODES = new Set([146, 292, 14031]);

/** The mapping types of Atlas Search, by field type; dates are epoch milliseconds. */
const MAPPINGS = {
  text: 'string',
  keyword: 'token',
  number: 'number',
  boolean: 'boolean',
  date: 'number',
} as const;

/** The analyzer of Atlas Search of each language. */
const ANALYZERS: Readonly<Record<SearchLanguage, string>> = {
  en: 'lucene.english',
  tr: 'lucene.turkish',
  de: 'lucene.german',
  fr: 'lucene.french',
  es: 'lucene.spanish',
  it: 'lucene.italian',
  pt: 'lucene.portuguese',
  nl: 'lucene.dutch',
  ru: 'lucene.russian',
};

/** The shortest word that matches with one typo, and with two. */
const TYPO_LENGTHS = [4, 8] as const;

const RANGES = { gt: '$gt', gte: '$gte', lt: '$lt', lte: '$lte' } as const;
/** The operators Atlas Search filters itself; a search with another runs its filter in a $match. */
const PLAIN_OPS: readonly SearchFilterOp[] = [
  'eq',
  'not-eq',
  'in',
  'not-in',
  'intersects',
  'not-intersects',
  'includes',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
];

/** A document of a collection: the id in `_id`, the stamp of its write, the fields. */
interface StoredDocument {
  readonly _id: string;
  readonly [field: string]: SearchValue | undefined;
}

/** The collection of the records (`getRecord`, `setRecordIf`), beside the indexes, after the prefix. */
const RECORDS = 'leyyo_search_records';

/** The error code of MongoDB for a collection that exists already. */
const NAMESPACE_EXISTS = 48;

/** The error code of MongoDB for a key that is taken (a unique index, `_id` included). */
const DUPLICATE_KEY = 11000;

/** A record: its key in `_id`, its value. */
interface StoredRecord {
  readonly _id: string;
  readonly value: string;
}

/** The mapping of a field in the definition of a search index. */
interface FieldMapping {
  readonly type: string;
  readonly analyzer?: string;
}

/** What a search aggregation gives: the page and the count. */
interface Faceted {
  readonly items: StoredDocument[];
  readonly meta: { readonly count?: { readonly total?: number }; readonly n?: number }[];
  /** The counts of a facet, under `f_<field>`. */
  readonly [facet: `f_${string}`]: { readonly _id: unknown; readonly n: number }[];
}

/**
 * Full-text search in MongoDB with Atlas Search (Atlas, or `mongodb/mongodb-atlas-local` with
 * `mongot`), over a store of `@leyyo/document-mongodb`:
 * `SearchMongo.create().configure(SEARCH_MONGO_CONFIG).attach()` reads `SEARCH_MONGO_*`,
 * `.configure({ url, database })` takes the options. At bootstrap it shares an attached
 * `DocumentMongodb` with the same parameters and `.native(...)`, or opens one of its own, which it
 * closes with itself. An index is a collection named after it behind the prefix of the engine
 * (`search_` by default: `search_products`), with the Atlas Search index `search` (static
 * mappings: `text` fields as `string` with the analyzer of their language, keywords as `token`,
 * numbers and dates as `number`, booleans as `boolean`); making or changing it waits until it is
 * ready; a collection without that search index is never taken for an index, nor dropped, and
 * one with documents is never made one. A search with words runs `$search` (every word or one of its synonyms, fuzzy when typos
 * are on, the last also as a `wildcard` prefix, boosted by the weights of the fields, the
 * conditions as `filter` / `mustNot`); one without runs a plain aggregation. A write waits until the search index shows it.
 */
export class SearchMongo extends SearchBase<mongodb.Db, SearchMongoOptions> {
  override readonly hasFacets: boolean = true;
  override readonly hasFieldWeights: boolean = true;
  override readonly hasSynonyms: boolean = true;
  override readonly hasTypoSettings: boolean = true;
  private readonly _library: SearchMongoNative | undefined;
  /** The collections known to have the search index. */
  private readonly _known = new Set<string>();
  private _stamps = 0;
  /**
   * The store of `@leyyo/document-mongodb` behind each client it opened, its own or a shared one. A client that opened after
   * the timeout of connect stays here until `shut` closes it, so it never takes the live one's place.
   */
  private readonly _opened = new Map<
    mongodb.Db,
    { readonly store: DocumentMongodb; readonly isOwned: boolean }
  >();

  /** The setup of a MongoDB search engine. */
  static create(name?: string): SearchMongoSetup {
    return new SearchMongoSetup(
      name,
      (settings, n, library, hooks) => new SearchMongo(n, settings, library, hooks),
      SearchMongoConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SearchSettings<SearchMongoOptions, SearchMongoOptions>,
    library: SearchMongoNative | undefined,
    hooks: HookSet<SearchHook> | undefined,
  ) {
    super('mongo', name, settings, library, hooks);
    this._library = library;
  }

  /** Every language of `SearchLanguage`: Atlas Search has a Lucene analyzer for each. */
  override get languages(): readonly SearchLanguage[] {
    return Object.keys(ANALYZERS) as SearchLanguage[];
  }

  /** The store of `@leyyo/document-mongodb` it works on, its own or a shared one, once it is open. */
  get store(): DocumentMongodb | undefined {
    return this.isConnected ? this._opened.get(this.native)?.store : undefined;
  }

  /**
   * Shares an attached MongoDB store with the same parameters, or opens one of its own.
   * @throws {DeveloperError} `leyyo.search.ambiguous-share` when several attached stores match.
   */
  protected async open(): Promise<mongodb.Db> {
    const setup = DocumentMongodb.create(this.name).configure(this._serverOf());
    const own = (this._library === undefined ? setup : setup.native(this._library)).$leyyo.build();
    const attached = documents
      .list()
      .filter((d): d is DocumentMongodb => d instanceof DocumentMongodb);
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
    const db = store.connected.db;
    this._opened.set(db, { store, isOwned: shared === undefined });
    return db;
  }

  protected async shut(native: mongodb.Db): Promise<void> {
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

  protected async check(native: mongodb.Db): Promise<void> {
    await native.command({ ping: 1 });
  }

  /**
   * Only a collection with the search index `search` of an engine is an index; another collection of the same
   * name is never taken for one, nor dropped.
   */
  protected async existsIndex(native: mongodb.Db, index: string): Promise<boolean> {
    if (!(await this._hasCollection(native, index))) {
      return false;
    }
    const found = await this._searchIndexOf(native, index);
    return found !== undefined && this._isOwn(found);
  }

  private async _searchIndexOf(
    native: mongodb.Db,
    index: string,
  ): Promise<mongodb.Document | undefined> {
    const [found]: mongodb.Document[] = await native
      .collection(this._name(index))
      .listSearchIndexes(INDEX)
      .toArray();
    return found;
  }

  /** Whether a search index was made by an engine: it maps the stamp of the writes. */
  private _isOwn(found: mongodb.Document): boolean {
    const definition = found['latestDefinition'] as
      { mappings?: { fields?: Record<string, unknown> } } | undefined;
    return definition?.mappings?.fields?.[STAMP] !== undefined;
  }

  /**
   * Makes the collection and its search index. A collection of the name that exists already is
   * taken only while it is empty (one whose search index was never made); one with documents is
   * not an index of the engine.
   * @throws {SearchQueryError} `not-a-search-index` for a collection with documents, or with a
   * search index of the application.
   */
  protected async makeIndex(
    native: mongodb.Db,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    const name = this._name(index);
    try {
      await native.createCollection(name);
    } catch (e) {
      if ((e as { code?: unknown } | undefined)?.code !== NAMESPACE_EXISTS) {
        throw e;
      }
    }
    // Asked after a create that succeeded too: MongoDB 7 and later answer it so for a collection
    // that exists with the same options.
    const found = await this._searchIndexOf(native, index);
    const isFree =
      found === undefined && (await native.collection(name).countDocuments({}, { limit: 1 })) === 0;
    // An index of an engine by now was made by another process meanwhile.
    if (!isFree && (found === undefined || !this._isOwn(found))) {
      throw this._queryError(index, 'ensure-index', 'not-a-search-index');
    }
    await this.updateIndex(native, index, shape);
  }

  protected async updateIndex(
    native: mongodb.Db,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    const target = native.collection(this._name(index));
    const definition = this._definitionOf(shape);
    const [current]: mongodb.Document[] = await target.listSearchIndexes(INDEX).toArray();
    if (current === undefined) {
      await target.createSearchIndex({ name: INDEX, definition });
    } else if (!this._sameMappings(current['latestDefinition'], definition)) {
      await target.updateSearchIndex(INDEX, definition);
    }
    await this._waitReady(target, index);
    this._known.add(index);
  }

  protected async removeIndex(native: mongodb.Db, index: string): Promise<void> {
    this._known.delete(index);
    await native.collection(this._name(index)).drop();
  }

  protected async upsertDocuments(
    native: mongodb.Db,
    index: string,
    documents: readonly SearchDocument[],
    _shape: SearchIndexShape,
    write: SearchWrite,
  ): Promise<void> {
    await this._assertKnown(native, index, 'upsert');
    const stamp = this._stampOf();
    const target = native.collection<StoredDocument>(this._name(index));
    await target.bulkWrite(
      documents.map((d) => ({
        replaceOne: {
          filter: { _id: d.id },
          replacement: this._stampedOf(d, stamp),
          upsert: true,
        },
      })),
      { ordered: false },
    );
    if (write.isWaiting) {
      await this._waitWritten(
        target,
        index,
        documents.map((d) => d.id),
        stamp,
      );
    }
  }

  protected async fetchDocuments(
    native: mongodb.Db,
    index: string,
    ids: readonly string[],
  ): Promise<SearchDocument[]> {
    await this._assertKnown(native, index, 'get');
    const found = await native
      .collection<StoredDocument>(this._name(index))
      .find({ _id: { $in: [...ids] } }, this._limit())
      .toArray();
    return found.map((d) => this._documentOf(d));
  }

  protected async deleteDocuments(
    native: mongodb.Db,
    index: string,
    ids: readonly string[],
    write: SearchWrite,
  ): Promise<void> {
    await this._assertKnown(native, index, 'delete');
    const target = native.collection<StoredDocument>(this._name(index));
    const { deletedCount } = await target.deleteMany({ _id: { $in: [...ids] } });
    if (deletedCount > 0 && write.isWaiting) {
      await this._waitDeleted(target, index, ids);
    }
  }

  protected async countDocuments(native: mongodb.Db, index: string): Promise<number> {
    await this._assertKnown(native, index, 'count');
    return native.collection(this._name(index)).countDocuments({}, this._limit());
  }

  protected async searchDocuments(
    native: mongodb.Db,
    index: string,
    query: SearchQuery,
  ): Promise<SearchPage> {
    await this._assertKnown(native, index, 'search');
    const target = native.collection<StoredDocument>(this._name(index));
    const words = searchMatcher.words(query.query);
    const page = [{ $skip: query.offset }, { $limit: query.limit }];
    if (words.length === 0) {
      const [result] = await target
        .aggregate<Faceted>(
          [
            { $match: this._matchOf(query.where) },
            {
              $facet: {
                items: [...this._sortStagesOf(query), ...page],
                meta: [{ $count: 'n' }],
                ...this._facetStagesOf(query),
              },
            },
          ],
          this._limit(),
        )
        .toArray();
      return {
        items: (result?.items ?? []).map((d) => this._documentOf(d)),
        total: result?.meta[0]?.n ?? 0,
        ...this._facetsOf(query, result),
      };
    }
    const texts = Object.entries(query.shape.fields).filter(([, f]) => f.type === 'text');
    if (texts.length === 0) {
      return { items: [], total: 0 };
    }
    const must = words.map((w, i) =>
      this._wordOperatorOf(w, i === words.length - 1, query.shape, texts),
    );
    // Groups and the operators Atlas Search has no filter for run in a $match after the search.
    const plain = query.where.every((f) => !('join' in f) && PLAIN_OPS.includes(f.op))
      ? (query.where as readonly SearchClause[])
      : undefined;
    const filter = (plain ?? [])
      .filter((c) => !this._isNegation(c))
      .map((c) => this._operatorOf(c));
    const mustNot = (plain ?? [])
      .filter((c) => this._isNegation(c))
      .map((c) => this._operatorOf(c));
    const [result] = await target
      .aggregate<Faceted>(
        [
          {
            $search: {
              index: INDEX,
              compound: {
                must,
                ...(filter.length === 0 ? {} : { filter }),
                ...(mustNot.length === 0 ? {} : { mustNot }),
              },
              sort:
                query.orderBy.length === 0
                  ? { score: { $meta: 'searchScore' }, _id: 1 }
                  : Object.fromEntries(
                      query.orderBy.map((o) => [
                        o.name === 'id' ? '_id' : o.name,
                        // A document without the field comes last in both directions.
                        {
                          order: o.direction === 'asc' ? 1 : -1,
                          noData: o.direction === 'asc' ? 'highest' : 'lowest',
                        },
                      ]),
                    ),
              ...(plain === undefined ? {} : { count: { type: 'total' } }),
            },
          },
          ...(plain === undefined
            ? [
                { $match: this._matchOf(query.where) },
                { $facet: { items: page, meta: [{ $count: 'n' }], ...this._facetStagesOf(query) } },
              ]
            : [
                {
                  $facet: {
                    items: page,
                    meta: [{ $replaceWith: '$$SEARCH_META' }, { $limit: 1 }],
                    ...this._facetStagesOf(query),
                  },
                },
              ]),
        ],
        this._limit(),
      )
      .toArray();
    return {
      items: (result?.items ?? []).map((d) => this._documentOf(d)),
      total: result?.meta[0]?.count?.total ?? result?.meta[0]?.n ?? 0,
      ...this._facetsOf(query, result),
    };
  }

  /**
   * A sub-pipeline of `$facet` per facet: the values of the field (an array's once per
   * document), counted, the most frequent first.
   */
  private _facetStagesOf(query: SearchQuery): Record<string, mongodb.Document[]> {
    return Object.fromEntries(
      query.facets.map((f) => [
        `f_${f}`,
        [
          {
            $project: {
              v: { $setUnion: [{ $cond: [{ $isArray: `$${f}` }, `$${f}`, [`$${f}`]] }, []] },
            },
          },
          { $unwind: '$v' },
          { $match: { v: { $ne: null } } },
          { $group: { _id: '$v', n: { $sum: 1 } } },
          { $sort: { n: -1, _id: 1 } },
          { $limit: SEARCH_FACET_VALUES },
        ],
      ]),
    );
  }

  /** The facets of a result, when the query asked for any. */
  private _facetsOf(query: SearchQuery, result: Faceted | undefined): { facets?: SearchFacets } {
    if (query.facets.length === 0) {
      return {};
    }
    return {
      facets: Object.fromEntries(
        query.facets.map((f) => [
          f,
          Object.fromEntries((result?.[`f_${f}`] ?? []).map((b) => [String(b._id), b.n])),
        ]),
      ),
    };
  }

  /** Reads the record by its `_id` from the collection, never through the search index. */
  protected override async readRecord(
    native: mongodb.Db,
    key: string,
  ): Promise<string | undefined> {
    const found = await native
      .collection<StoredRecord>(this._name(RECORDS))
      .findOne({ _id: key }, this._limit());
    return found?.value;
  }

  /**
   * Writes a record in one operation of a single document, which MongoDB applies atomically:
   * a create is `insertOne`, where the unique `_id` lets only one of the takers in (the others get
   * a duplicate key, `false`); a change or a removal filters on `_id` and the value expected, so
   * it matches only while the document still holds it, and its count says whether it was written.
   */
  protected override async writeRecordIf(
    native: mongodb.Db,
    key: string,
    expected: string | undefined,
    next: string | undefined,
  ): Promise<boolean> {
    const target = native.collection<StoredRecord>(this._name(RECORDS));
    if (expected === undefined) {
      if (next === undefined) {
        return (await target.countDocuments({ _id: key }, { limit: 1 })) === 0;
      }
      try {
        await target.insertOne({ _id: key, value: next });
        return true;
      } catch (e) {
        if ((e as { code?: unknown } | undefined)?.code === DUPLICATE_KEY) {
          return false;
        }
        throw e;
      }
    }
    if (next === undefined) {
      const { deletedCount } = await target.deleteOne({ _id: key, value: expected });
      return deletedCount === 1;
    }
    const { matchedCount } = await target.updateOne(
      { _id: key, value: expected },
      { $set: { value: next } },
    );
    return matchedCount === 1;
  }

  protected errorClassOf(e: unknown): SearchErrorClass | undefined {
    if (!(e instanceof Error)) {
      return undefined;
    }
    if (e.name === 'MongoNetworkTimeoutError' || e.name === 'MongoOperationTimeoutError') {
      return SearchTimeoutError;
    }
    if (
      e.name.startsWith('MongoNetwork') ||
      e.name === 'MongoServerSelectionError' ||
      e.name === 'MongoTopologyClosedError' ||
      e.name === 'MongoNotConnectedError' ||
      e.name.startsWith('PoolCleared')
    ) {
      return SearchUnavailableError;
    }
    const code = (e as { code?: unknown }).code;
    if (code === MAX_TIME_EXPIRED) {
      return SearchTimeoutError;
    }
    if (typeof code === 'number' && AUTH_CODES.has(code)) {
      return SearchAuthenticationError;
    }
    if (typeof code === 'number' && QUOTA_CODES.has(code)) {
      return SearchQuotaError;
    }
    return e.name === 'MongoServerError' || e.name === 'MongoInvalidArgumentError'
      ? SearchQueryError
      : undefined;
  }

  /**
   * The operator of one word of a query over the text fields: the word (analyzed by each field's
   * analyzer, with `fuzzy` when typos are on), the last word also as a `wildcard` prefix, and the
   * other words of its synonym groups; any of them matches. With different weights each field is
   * its own path, its score boosted by its weight.
   */
  private _wordOperatorOf(
    word: string,
    isLast: boolean,
    shape: SearchIndexShape,
    texts: readonly (readonly [string, SearchField])[],
  ): mongodb.Document {
    const isWeighted = new Set(texts.map(([, f]) => f.weight)).size > 1;
    const paths: { path: string | string[]; boost?: number }[] = isWeighted
      ? texts.map(([n, f]) => ({ path: n, boost: f.weight }))
      : [{ path: texts.map(([n]) => n) }];
    const synonyms = [...new Set(shape.synonyms.filter((g) => g.includes(word)).flat())].filter(
      (s) => s !== word,
    );
    const operators = paths.flatMap(({ path, boost }) => {
      const score = boost === undefined ? {} : { score: { boost: { value: boost } } };
      return [
        { text: { query: word, path, ...this._fuzzyOf(word, shape), ...score } },
        // Words are runs of letters and digits, so they never carry the syntax of a wildcard.
        ...(isLast
          ? [{ wildcard: { query: `${word}*`, path, allowAnalyzedField: true, ...score } }]
          : []),
        ...synonyms.map((s) => ({ text: { query: s, path, ...score } })),
      ];
    });
    return operators.length === 1
      ? (operators[0] ?? {})
      : { compound: { should: operators, minimumShouldMatch: 1 } };
  }

  /**
   * The `fuzzy` option of a word when typos are on: one edit from 4 letters, two from 8; none
   * otherwise (exact words, as Atlas Search does by default).
   */
  private _fuzzyOf(word: string, shape: SearchIndexShape): { fuzzy?: { maxEdits: number } } {
    if (shape.typos !== true) {
      return {};
    }
    const maxEdits = TYPO_LENGTHS.filter((l) => word.length >= l).length;
    return maxEdits === 0 ? {} : { fuzzy: { maxEdits } };
  }

  /**
   * The definition of the search index of a shape: static mappings of the declared fields, a text
   * field with the analyzer of its language.
   */
  private _definitionOf(shape: SearchIndexShape): mongodb.Document {
    const fields: Record<string, FieldMapping> = {
      _id: { type: 'token' },
      [STAMP]: { type: 'token' },
    };
    for (const [name, field] of Object.entries(shape.fields)) {
      fields[name] = {
        type: MAPPINGS[(field satisfies SearchField).type],
        ...(field.language === undefined ? {} : { analyzer: ANALYZERS[field.language] }),
      };
    }
    return { mappings: { dynamic: false, fields } };
  }

  /** Whether the definition of an index has the mappings (types and analyzers) of another. */
  private _sameMappings(current: unknown, wanted: mongodb.Document): boolean {
    const mappings = (
      current as { mappings?: { fields?: Record<string, Partial<FieldMapping>> } } | undefined
    )?.mappings?.fields;
    const fields = (wanted['mappings'] as { fields: Record<string, FieldMapping> }).fields;
    if (mappings === undefined) {
      return false;
    }
    const names = Object.keys(fields);
    return (
      names.length === Object.keys(mappings).length &&
      names.every(
        (n) =>
          mappings[n]?.type === fields[n]?.type && mappings[n]?.analyzer === fields[n]?.analyzer,
      )
    );
  }

  /**
   * Fails unless the collection exists with its search index.
   * @throws {SearchQueryError} when it does not.
   */
  private async _assertKnown(native: mongodb.Db, index: string, op: string): Promise<void> {
    if (this._known.has(index)) {
      return;
    }
    if (!(await this._hasCollection(native, index))) {
      throw this._queryError(index, op, 'no-index');
    }
    const found = await this._searchIndexOf(native, index);
    if (found === undefined || !this._isOwn(found)) {
      throw this._queryError(index, op, 'no-search-index');
    }
    this._known.add(index);
  }

  /** Whether the collection of an index exists, with or without its search index. */
  private async _hasCollection(native: mongodb.Db, index: string): Promise<boolean> {
    const found = await native
      .listCollections({ name: this._name(index) }, { nameOnly: true })
      .toArray();
    return found.length > 0;
  }

  /**
   * The name of the collection of an index (or of the records): the name after the prefix of the
   * engine, `search_` by default, so it never takes the name of a collection of the application.
   */
  private _name(index: string): string {
    return this.prefixedName(this.resolved().prefix, index);
  }

  /**
   * Waits until the search index of a collection is built and answers queries.
   * @throws {SearchTimeoutError} when it is not in time.
   */
  private async _waitReady(target: mongodb.Collection, index: string): Promise<void> {
    const until = Date.now() + this._indexWaitMs();
    // A call that ran out of its time stops waiting; its caller has its error already.
    while (Date.now() < until && this.callSignal?.aborted !== true) {
      const [found]: mongodb.Document[] = await target.listSearchIndexes(INDEX).toArray();
      if (found?.['queryable'] === true && found['status'] === 'READY') {
        return;
      }
      await this._sleep();
    }
    throw new SearchTimeoutError({
      connection: this.name,
      driver: this.tech,
      op: 'ensure-index',
      index,
      reason: 'index-not-ready',
    });
  }

  /**
   * Waits until the search index shows a write. Another write of the same documents meanwhile
   * replaces their stamps, so each has to show this one or a later one: a stamp that sorts after
   * it, or one the collection has shown since (the clock of another process may be behind). A
   * document that was deleted meanwhile is not waited for.
   * @throws {SearchTimeoutError} when it does not in time; the write itself is done.
   */
  private async _waitWritten(
    target: mongodb.Collection<StoredDocument>,
    index: string,
    ids: readonly string[],
    stamp: string,
  ): Promise<void> {
    const later = new Set([stamp]);
    let present = [...ids];
    await this._waitUntil(index, 'upsert', async (isFirst) => {
      if (!isFirst) {
        const stored = await target
          .find({ _id: { $in: [...ids] } }, { projection: { [STAMP]: 1 } })
          .toArray();
        present = stored.map((d) => d._id);
        stored.forEach((d) => later.add(String(d[STAMP])));
      }
      if (present.length === 0) {
        return true;
      }
      const shown = await this._countShown(target, [
        { in: { path: '_id', value: present } },
        {
          compound: {
            should: [
              { range: { path: STAMP, gte: stamp } },
              { in: { path: STAMP, value: [...later] } },
            ],
            minimumShouldMatch: 1,
          },
        },
      ]);
      return shown >= present.length;
    });
  }

  /**
   * Waits until the search index no longer shows deleted documents; one written again meanwhile is
   * not waited for.
   * @throws {SearchTimeoutError} when it still does in the end; the delete itself is done.
   */
  private async _waitDeleted(
    target: mongodb.Collection<StoredDocument>,
    index: string,
    ids: readonly string[],
  ): Promise<void> {
    let gone = [...ids];
    await this._waitUntil(index, 'delete', async (isFirst) => {
      if (!isFirst) {
        const stored = await target
          .find({ _id: { $in: gone } }, { projection: { _id: 1 } })
          .toArray();
        const again = new Set(stored.map((d) => d._id));
        gone = gone.filter((i) => !again.has(i));
      }
      return (
        gone.length === 0 ||
        (await this._countShown(target, [{ in: { path: '_id', value: gone } }])) === 0
      );
    });
  }

  /** How many documents the search index shows for every operator. */
  private async _countShown(
    target: mongodb.Collection<StoredDocument>,
    filter: readonly mongodb.Document[],
  ): Promise<number> {
    const [meta] = await target
      .aggregate<{ count?: { total?: number } }>([
        { $searchMeta: { index: INDEX, compound: { filter }, count: { type: 'total' } } },
      ])
      .toArray();
    return meta?.count?.total ?? 0;
  }

  /** Asks until the search index shows what a write waits for. */
  private async _waitUntil(
    index: string,
    op: string,
    isDone: (isFirst: boolean) => Promise<boolean>,
  ): Promise<void> {
    const until = Date.now() + this._indexWaitMs();
    for (let isFirst = true; !(await isDone(isFirst)); isFirst = false) {
      if (Date.now() >= until || this.callSignal?.aborted === true) {
        throw new SearchTimeoutError({
          connection: this.name,
          driver: this.tech,
          op,
          index,
          reason: 'not-searchable-yet',
        });
      }
      await this._sleep();
    }
  }

  /**
   * A new stamp for the documents of one write: unique, and sorted by the time of the write. The
   * `t` sorts it after the stamps until 2026-12-25, which began with the process id.
   */
  private _stampOf(): string {
    this._stamps += 1;
    const count = String(this._stamps).padStart(12, '0');
    return `t${new Date().toISOString()}-${count}-${Math.random().toString(36).slice(2)}`;
  }

  /** A document as the collection keeps it: the id in `_id`, the stamp of its write. */
  private _stampedOf(document: SearchDocument, stamp: string): Omit<StoredDocument, '_id'> {
    const stored: Record<string, SearchValue> = { [STAMP]: stamp };
    for (const [name, value] of Object.entries(document)) {
      if (name !== 'id' && value !== null && value !== undefined) {
        stored[name] = Array.isArray(value)
          ? [...(value as readonly string[])]
          : (value as SearchValue);
      }
    }
    return stored;
  }

  /** A document of the collection without its own fields (`_id`, the stamp, sort helpers). */
  private _documentOf(stored: StoredDocument): SearchDocument {
    const document: Record<string, SearchValue> = { id: stored._id };
    for (const [name, value] of Object.entries(stored)) {
      if (!name.startsWith('_') && value !== undefined) {
        document[name] = value;
      }
    }
    return document as SearchDocument;
  }

  /** Whether a clause is a negation, run as `mustNot` of its positive form. */
  private _isNegation(clause: SearchClause): boolean {
    return clause.op === 'not-eq' || clause.op === 'not-in' || clause.op === 'not-intersects';
  }

  /** A plain clause as an operator of Atlas Search; a negation as its positive form. */
  private _operatorOf(clause: SearchClause): mongodb.Document {
    const { op, values } = clause;
    const path = clause.name === 'id' ? '_id' : clause.name;
    const [first, second] = values;
    switch (op) {
      case 'eq':
      case 'not-eq':
        return { equals: { path, value: first } };
      case 'in':
      case 'not-in':
      case 'intersects':
      case 'not-intersects':
        return { in: { path, value: [...values] } };
      case 'includes':
        return { compound: { filter: values.map((v) => ({ equals: { path, value: v } })) } };
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte':
        return { range: { path, [op]: first } };
      case 'between':
        return { range: { path, gte: first, lte: second } };
      // Never given: they run in the $match (PLAIN_OPS).
      case 'starts':
      case 'contains':
      case 'matches':
      case 'null':
      case 'not-null':
        return {};
    }
  }

  /** The filter as one of MongoDB's query language. */
  private _matchOf(where: readonly SearchFilter[]): mongodb.Document {
    const parts = where.map((f) =>
      this.foldFilter<mongodb.Document>(f, {
        leaf: (c) => this._conditionOf(c),
        and: (items) => ({ $and: items }),
        or: (items) => ({ $or: items }),
      }),
    );
    return parts.length === 0 ? {} : { $and: parts };
  }

  /** A clause as a condition of MongoDB's query language. */
  private _conditionOf(clause: SearchClause): mongodb.Document {
    const { op, values } = clause;
    const path = clause.name === 'id' ? '_id' : clause.name;
    const [first, second] = values;
    const escaped = String(first).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    switch (op) {
      case 'eq':
        return { [path]: { $eq: first } };
      case 'not-eq':
        return { [path]: { $ne: first } };
      case 'in':
      case 'intersects':
        return { [path]: { $in: [...values] } };
      case 'not-in':
      case 'not-intersects':
        return { [path]: { $nin: [...values] } };
      case 'includes':
        return { [path]: { $all: [...values] } };
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte':
        return { [path]: { [RANGES[op]]: first } };
      case 'between':
        return { [path]: { $gte: first, $lte: second } };
      case 'starts':
        return { [path]: { $regex: `^${escaped}` } };
      case 'contains':
        return { [path]: { $regex: escaped } };
      case 'matches':
        // Atomic groups, never `.*`: PCRE would backtrack (wildcard.ts).
        return { [path]: { $regex: mongoWildcard.regexOf(String(first)) } };
      // A document never keeps a null: the field is missing.
      case 'null':
        return { [path]: { $exists: false } };
      case 'not-null':
        return { [path]: { $exists: true } };
    }
  }

  /**
   * The stages of the sort of a plain aggregation: a flag per key puts the documents without the
   * field last in both directions.
   */
  private _sortStagesOf(query: SearchQuery): mongodb.Document[] {
    const flags: Record<string, unknown> = {};
    const sort: Record<string, 1 | -1> = {};
    query.orderBy.forEach((o, i) => {
      const direction = o.direction === 'asc' ? 1 : -1;
      if (o.name === 'id') {
        sort['_id'] = direction;
        return;
      }
      const flag = `_s${String(i)}`;
      flags[flag] = { $cond: [{ $gt: [`$${o.name}`, null] }, 0, 1] };
      sort[flag] = 1;
      sort[o.name] = direction;
    });
    return [...(Object.keys(flags).length === 0 ? [] : [{ $addFields: flags }]), { $sort: sort }];
  }

  private _queryError(index: string, op: string, reason: string): SearchQueryError {
    return new SearchQueryError({ connection: this.name, driver: this.tech, op, index, reason });
  }

  /**
   * The server-side limit of a read: the time left of the call (`maxTimeMS`), so MongoDB stops a
   * read the caller gave up (error 50, `SearchTimeoutError`); none without a limit.
   */
  private _limit(): { maxTimeMS?: number } {
    const timeLeftMs = this.callTimeLeftMs;
    return timeLeftMs === undefined ? {} : { maxTimeMS: timeLeftMs };
  }

  private _sleep(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }

  /** How long the engine waits for Atlas Search. */
  private _indexWaitMs(): number {
    return this.resolved().indexWaitMs ?? 60_000;
  }

  /** The connection parameters of the options: those of `@leyyo/document-mongodb` (`dsr.5.5`). */
  private _serverOf(): DocumentMongodbOptions {
    const o = this.resolved();
    return {
      url: o.url,
      database: o.database,
      username: o.username,
      password: o.password,
      scanLimit: o.scanLimit,
    };
  }
}
