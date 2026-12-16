import { type HookSet, logger, networkErrors, transportPolicy } from '@leyyo/core';
import { createHash } from 'node:crypto';
import type * as TypesenseModule from 'typesense';
import type {
  Client,
  CollectionFieldSchema,
  CollectionDropFieldSchema,
  ConfigurationOptions,
  FieldType,
  SearchParams,
} from 'typesense';
import {
  SEARCH_FACET_VALUES,
  SearchBase,
  type SearchClause,
  type SearchDocument,
  type SearchErrorClass,
  type SearchField,
  type SearchFilterOp,
  SearchFilterOpItems,
  type SearchHook,
  type SearchIndexShape,
  type SearchLanguage,
  type SearchPage,
  type SearchQuery,
  SearchQueryError,
  type SearchScalar,
  type SearchSettings,
  SearchSetup,
  SearchTimeoutError,
  SearchUnavailableError,
} from '@leyyo/search';
import { SearchTypesenseConfig, type SearchTypesenseOptions } from './config/typesense.config.ts';

/**
 * The library's own options of `.native(...)`: the nearest node, the client's timeouts and retries,
 * headers, HTTP agents, the log level. The nodes and the API key are the options'.
 */
export type SearchTypesenseNative = Omit<
  ConfigurationOptions,
  'apiKey' | 'nodes' | 'masterNode' | 'readReplicaNodes'
>;

/** The operators Typesense cannot filter with. */
const UNSUPPORTED_OPS: readonly SearchFilterOp[] = [
  'starts',
  'contains',
  'matches',
  'null',
  'not-null',
];

/**
 * The setup of `SearchTypesense`: `.configure(...)`, `.native(...)` with the options of the
 * client, `.attach()`.
 */
export class SearchTypesenseSetup extends SearchSetup<
  SearchTypesense,
  SearchTypesenseOptions,
  SearchTypesenseOptions,
  SearchTypesenseNative
> {}

const log = logger.named('leyyo.search.SearchTypesense');

/** The keys of the client's options that the options of the engine set. */
const OWN_KEYS = ['apiKey', 'nodes', 'masterNode', 'readReplicaNodes'] as const;

/**
 * The field that keeps a copy of the id: Typesense cannot sort by its own `id`. A declared field
 * never starts with `_`.
 */
const ID_KEY = '_id';

/**
 * The prefix of the field that keeps the digests of a keyword field (`_k_code` for `code`).
 * Typesense compares a string filter (`:=`) after folding the case and dropping the symbols, so
 * `a-b.c` would equal `ABC` and `a'b'` would equal `ab`; equality and lists of a keyword run on the
 * SHA-256 digest of each value instead, lowercase hex, which no folding changes. A declared field
 * never starts with `_`.
 */
const EXACT_PREFIX = '_k_';

/** The operators of a keyword that run on its digests (`EXACT_PREFIX`). */
const EXACT_OPS: readonly SearchFilterOp[] = [
  'eq',
  'not-eq',
  'in',
  'not-in',
  'includes',
  'intersects',
  'not-intersects',
];

/** The operators of `id` that run on Typesense's own `id`, which it compares exactly. */
const ID_OPS: readonly SearchFilterOp[] = ['eq', 'not-eq', 'in', 'not-in'];

/** The documents written back at once when the digests of an existing collection are filled. */
const BACKFILL_BATCH = 1000;

/** The languages Typesense stems (Snowball), each its own `locale`. */
const LANGUAGES: readonly SearchLanguage[] = ['en', 'tr', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'ru'];

/** The ids of the synonyms of an index start with it; others are left alone. */
const SYNONYM_ID = 'leyyo-';

/** A synonym of a collection as the server lists it. */
interface SynonymOf {
  readonly id: string;
}

/** The most documents a search gives at once. */
const MAX_PAGE = 250;

/**
 * A Typesense engine: `SearchTypesense.create().configure(SEARCH_TYPESENSE_CONFIG).attach()` reads
 * `SEARCH_TYPESENSE_*`, `.configure({ nodes, apiKey })` takes the options. An index is a Typesense
 * collection: every declared field is in its schema as optional, with a copy of the id in `_id`
 * to sort by; undeclared fields are kept without being indexed. A query needs every one of its
 * words, the last one as a prefix; Typesense's typo tolerance stays on unless the spec turns it
 * off. A search sorts by at most three keys, `id` among them. A text field with a language has its
 * `locale` and is stemmed (`stem: true`); the weights of text fields are `query_by_weights`; the
 * synonyms are multi-way synonyms of the collection.
 */
export class SearchTypesense extends SearchBase<Client, SearchTypesenseOptions> {
  override readonly hasFacets: boolean = true;
  /** `query_by_weights` of every search with a query. */
  override readonly hasFieldWeights: boolean = true;
  /** Multi-way synonyms of the collection, `leyyo-{n}` for the n-th group. */
  override readonly hasSynonyms: boolean = true;
  /** `num_typos` of every search: 2 when on, 0 when off, the server's default when not given. */
  override readonly hasTypoSettings: boolean = true;
  private readonly _library: SearchTypesenseNative;
  /** The client library, loaded on the first open. */
  private _typesense: typeof TypesenseModule | undefined;

  /** The setup of a Typesense engine. */
  static create(name?: string): SearchTypesenseSetup {
    return new SearchTypesenseSetup(
      name,
      (settings, n, library, hooks) => new SearchTypesense(n, settings, library, hooks),
      SearchTypesenseConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SearchSettings<SearchTypesenseOptions, SearchTypesenseOptions>,
    library: SearchTypesenseNative | undefined,
    hooks: HookSet<SearchHook> | undefined,
  ) {
    super('typesense', name, settings, library, hooks);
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
  protected override toOptions(values: SearchTypesenseOptions): SearchTypesenseOptions {
    this._checkTransport(values);
    return values;
  }

  /**
   * Reports the connection to the transport policy of `@leyyo/core` (common-1660): off loopback
   * every node goes over `https://` with the certificate verified (the API key goes with every
   * call), unless the engine has an exception (`insecure`).
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  private _checkTransport(options: SearchTypesenseOptions): void {
    const isUnverified = this._library.httpsAgent?.options.rejectUnauthorized === false;
    for (const node of options.nodes) {
      transportPolicy.check({
        kind: 'typesense',
        name: this.name,
        address: node,
        tls: !/^https:/i.test(node) ? 'none' : isUnverified ? 'unverified' : 'verified',
        hasCredentials: true,
        insecure: options.insecure,
        setting:
          'SEARCH_TYPESENSE_NODES (https://), the httpsAgent of .native(...) (a private CA: new Agent({ ca })), or SEARCH_TYPESENSE_INSECURE_REASON',
      });
    }
  }

  /** Every language of the spec: Typesense stems each with its Snowball stemmer. */
  override get languages(): readonly SearchLanguage[] {
    return LANGUAGES;
  }

  /**
   * Loads the client library (an application whose engine never opens never loads it) and creates
   * the client; the nodes and the API key of the options win over `.native(...)`.
   */
  protected async open(): Promise<Client> {
    this._typesense ??= await import('typesense');
    const { Client } = this._typesense;
    const { nodes, apiKey } = this.resolved();
    for (const key of OWN_KEYS) {
      if ((this._library as Partial<ConfigurationOptions>)[key] !== undefined) {
        log.warn('an option of .native(...) is overridden by the options', {
          option: key,
          engine: this.name,
        });
      }
    }
    const library = Object.fromEntries(
      Object.entries(this._library).filter(([k]) => !(OWN_KEYS as readonly string[]).includes(k)),
    ) as SearchTypesenseNative;
    const client = new Client({ ...library, nodes: nodes.map((url) => ({ url })), apiKey });
    // The list of collections needs the key, unlike the health check.
    await client.collections().retrieve({ exclude_fields: 'fields' });
    return client;
  }

  protected shut(): Promise<void> {
    return Promise.resolve();
  }

  protected async check(native: Client): Promise<void> {
    const health = await native.health.retrieve();
    if (!health.ok) {
      throw new SearchUnavailableError({
        connection: this.name,
        driver: this.tech,
        op: 'ping',
        reason: 'not-ok',
      });
    }
  }

  protected existsIndex(native: Client, index: string): Promise<boolean> {
    return native.collections(index).exists();
  }

  protected async makeIndex(native: Client, index: string, shape: SearchIndexShape): Promise<void> {
    await native.collections().create({
      name: index,
      fields: [
        { name: ID_KEY, type: 'string', sort: true },
        ...Object.entries(shape.fields).map(([n, f]) => this._fieldOf(n, f)),
        ...this._exactFieldsOf(shape),
      ],
    });
    await this._putSynonyms(native, index, shape);
  }

  protected async updateIndex(
    native: Client,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    const { fields, num_documents: count } = await native.collections(index).retrieve();
    const known = new Map(fields.map((f) => [f.name, f]));
    const changes: (CollectionFieldSchema | CollectionDropFieldSchema)[] = [];
    if (!known.has(ID_KEY)) {
      changes.push({ name: ID_KEY, type: 'string', sort: true, optional: true });
    }
    for (const [name, field] of Object.entries(shape.fields)) {
      const wanted = this._fieldOf(name, field);
      const current = known.get(name);
      if (
        current?.type === wanted.type &&
        current.sort === (wanted.sort ?? current.sort) &&
        (current.locale ?? '') === (wanted.locale ?? '') &&
        (current.stem ?? false) === (wanted.stem ?? false)
      ) {
        continue;
      }
      if (current !== undefined) {
        changes.push({ name, drop: true });
      }
      changes.push(wanted);
    }
    // The digests of the keywords; a collection made before them gets them, and its documents
    // are written again with them, else a filter on a keyword would find none of them.
    let isFilled = true;
    for (const wanted of this._exactFieldsOf(shape)) {
      const current = known.get(wanted.name);
      if (current?.type === wanted.type) {
        continue;
      }
      if (current !== undefined) {
        changes.push({ name: wanted.name, drop: true });
      }
      changes.push(wanted);
      isFilled = false;
    }
    if (changes.length > 0) {
      await native.collections(index).update({ fields: changes });
    }
    if (!isFilled && count > 0) {
      await this._fillDigests(native, index, shape);
    }
    await this._putSynonyms(native, index, shape);
  }

  protected async removeIndex(native: Client, index: string): Promise<void> {
    await native.collections(index).delete();
  }

  protected async upsertDocuments(
    native: Client,
    index: string,
    documents: readonly SearchDocument[],
  ): Promise<void> {
    const shape = this.indexShape(index);
    await native
      .collections(index)
      .documents()
      .import(
        documents.map((d) => this._stored(d, shape)),
        { action: 'upsert' },
      );
  }

  protected async fetchDocuments(
    native: Client,
    index: string,
    ids: readonly string[],
  ): Promise<SearchDocument[]> {
    const found: SearchDocument[] = [];
    for (let start = 0; start < ids.length; start += MAX_PAGE) {
      const part = ids.slice(start, start + MAX_PAGE);
      const page = await this._search(native, index, {
        q: '*',
        // Typesense's own id is compared exactly, unlike a string field (`EXACT_PREFIX`).
        filter_by: `id:=${this._listOf(part)}`,
        limit: part.length,
      });
      found.push(...page.items);
    }
    return found;
  }

  protected async deleteDocuments(
    native: Client,
    index: string,
    ids: readonly string[],
  ): Promise<void> {
    await native
      .collections(index)
      .documents()
      .delete({ filter_by: `id:=${this._listOf(ids)}` });
  }

  protected async countDocuments(native: Client, index: string): Promise<number> {
    return (await native.collections(index).retrieve()).num_documents;
  }

  protected async searchDocuments(
    native: Client,
    index: string,
    query: SearchQuery,
  ): Promise<SearchPage> {
    const texts = Object.entries(query.shape.fields).filter(([, f]) => f.type === 'text');
    const { typos } = query.shape;
    if (query.query !== '' && texts.length === 0) {
      // Nothing is searched; still fail on a missing index.
      await native.collections(index).retrieve();
      return { items: [], total: 0 };
    }
    return this._search(native, index, {
      q: query.query === '' ? '*' : query.query,
      ...(query.query === ''
        ? {}
        : {
            query_by: texts.map(([n]) => n).join(','),
            // Without weights Typesense ranks a match in an earlier field higher.
            query_by_weights: texts.map(([, f]) => String(f.weight)).join(','),
            prefix: true,
            drop_tokens_threshold: 0,
            ...(typos === undefined ? {} : { num_typos: typos ? 2 : 0 }),
          }),
      ...(query.where.length === 0
        ? {}
        : {
            filter_by: query.where
              .map((f) =>
                this.foldFilter(f, {
                  leaf: (c) => this._filterOf(c),
                  and: (parts) => `(${parts.join(' && ')})`,
                  or: (parts) => `(${parts.join(' || ')})`,
                }),
              )
              .join(' && '),
          }),
      ...(query.orderBy.length === 0
        ? {}
        : {
            sort_by: query.orderBy
              .map((o) =>
                o.name === 'id'
                  ? `${ID_KEY}:${o.direction}`
                  : `${o.name}(missing_values: last):${o.direction}`,
              )
              .join(','),
          }),
      offset: query.offset,
      limit: query.limit,
      ...(query.facets.length === 0
        ? {}
        : { facet_by: query.facets.join(','), max_facet_values: SEARCH_FACET_VALUES }),
    });
  }

  protected errorClassOf(e: unknown): SearchErrorClass | undefined {
    // Before the library is loaded no error is one of its own.
    const errors = this._typesense?.Errors;
    if (errors !== undefined && e instanceof errors.ImportError) {
      return SearchQueryError;
    }
    if (errors !== undefined && e instanceof errors.TypesenseError) {
      const status = e.httpStatus;
      return status === undefined ? undefined : this.classOfStatus(status);
    }
    // A request that got no answer is an error of axios: timed out (ECONNABORTED, ETIMEDOUT),
    // refused or reset (a network code), or anything else (a canceled request, a bad option),
    // which fails the call only.
    const axios = e as { isAxiosError?: unknown; code?: unknown } | null;
    if (axios?.isAxiosError !== true) {
      return undefined;
    }
    if (axios.code === 'ECONNABORTED' || axios.code === 'ETIMEDOUT') {
      return SearchTimeoutError;
    }
    return networkErrors.isNetwork(e) ? SearchUnavailableError : undefined;
  }

  /** Runs a search and gives the documents without the copy of the id. */
  private async _search(
    native: Client,
    index: string,
    params: SearchParams<SearchDocument>,
  ): Promise<SearchPage> {
    // A search that ran out of its time closes its request and stops its retries.
    const result = await native
      .collections<SearchDocument>(index)
      .documents()
      .search(params, { abortSignal: this.callSignal ?? null });
    return {
      items: (result.hits ?? []).map(
        (h) =>
          Object.fromEntries(
            Object.entries(h.document).filter(([k]) => k !== ID_KEY && !k.startsWith(EXACT_PREFIX)),
          ) as SearchDocument,
      ),
      total: result.found,
      ...(result.facet_counts === undefined || result.facet_counts.length === 0
        ? {}
        : {
            facets: Object.fromEntries(
              result.facet_counts.map((f) => [
                f.field_name,
                Object.fromEntries(f.counts.map((c) => [c.value, c.count])),
              ]),
            ),
          }),
    };
  }

  /**
   * Brings the synonyms of the collection to the shape: a multi-way synonym per group, the ones of
   * a dropped group deleted. The deprecated synonyms API of the library warns on the console, so
   * the calls go through its `apiCall`.
   */
  private async _putSynonyms(
    native: Client,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    const path = `/collections/${encodeURIComponent(index)}/synonyms`;
    const wanted = shape.synonyms.map((g, i) => ({ id: `${SYNONYM_ID}${String(i)}`, synonyms: g }));
    for (const synonym of wanted) {
      await native.apiCall.put(`${path}/${synonym.id}`, { synonyms: synonym.synonyms });
    }
    const { synonyms } = await native.apiCall.get<{ synonyms: SynonymOf[] }>(path);
    for (const { id } of synonyms) {
      if (id.startsWith(SYNONYM_ID) && !wanted.some((w) => w.id === id)) {
        await native.apiCall.delete(`${path}/${encodeURIComponent(id)}`);
      }
    }
  }

  /** The schema of a declared field; every one is optional. */
  private _fieldOf(name: string, field: SearchField): CollectionFieldSchema {
    const types: Record<SearchField['type'], FieldType> = {
      text: 'string',
      keyword: 'string',
      number: 'float',
      boolean: 'bool',
      date: 'int64',
    };
    const type = types[field.type];
    return {
      name,
      type: field.isArray ? (`${type}[]` as FieldType) : type,
      optional: true,
      ...(field.type === 'keyword' && !field.isArray ? { sort: true } : {}),
      ...(field.language === undefined ? {} : { locale: field.language, stem: true }),
      // Keywords and booleans are counted as facets.
      ...(field.type === 'keyword' || field.type === 'boolean' ? { facet: true } : {}),
    };
  }

  /** A clause as a `filter_by` expression of Typesense. */
  private _filterOf(clause: SearchClause): string {
    const { op } = clause;
    let name: string;
    let values: readonly SearchScalar[] = clause.values;
    if (clause.name === 'id') {
      name = ID_OPS.includes(op) ? 'id' : ID_KEY;
    } else if (clause.type === 'keyword' && EXACT_OPS.includes(op)) {
      name = `${EXACT_PREFIX}${clause.name}`;
      values = values.map((v) => this._digest(v));
    } else {
      name = clause.name;
    }
    const [first, second] = values.map((v) => this._valueOf(v));
    switch (op) {
      case 'eq':
        return `${name}:=${String(first)}`;
      case 'not-eq':
        return `${name}:!=${String(first)}`;
      case 'gt':
        return `${name}:>${String(first)}`;
      case 'gte':
        return `${name}:>=${String(first)}`;
      case 'lt':
        return `${name}:<${String(first)}`;
      case 'lte':
        return `${name}:<=${String(first)}`;
      case 'between':
        return `${name}:[${String(first)}..${String(second)}]`;
      case 'in':
      case 'intersects':
        return `${name}:=${this._listOf(values)}`;
      case 'not-in':
      case 'not-intersects':
        return `${name}:!=${this._listOf(values)}`;
      case 'includes':
        return `(${values.map((v) => `${name}:=${this._valueOf(v)}`).join(' && ')})`;
      // Not in filterOps (UNSUPPORTED_OPS).
      case 'starts':
      case 'contains':
      case 'matches':
      case 'null':
      case 'not-null':
        return '';
    }
  }

  /**
   * Every operator but `null` and `not-null` (Typesense filters no missing field) and the text
   * ones (its filters have no prefix or pattern of a keyword).
   */
  override get filterOps(): readonly SearchFilterOp[] {
    return SearchFilterOpItems.filter((o) => !UNSUPPORTED_OPS.includes(o));
  }

  /** The schemas of the digests of the keyword fields (`EXACT_PREFIX`). */
  private _exactFieldsOf(shape: SearchIndexShape): CollectionFieldSchema[] {
    return Object.entries(shape.fields)
      .filter(([, f]) => f.type === 'keyword')
      .map(([n, f]) => ({
        name: `${EXACT_PREFIX}${n}`,
        type: f.isArray ? 'string[]' : 'string',
        optional: true,
      }));
  }

  /** A document as it is stored: the copy of the id and the digests of its keywords. */
  private _stored(document: SearchDocument, shape: SearchIndexShape): Record<string, unknown> {
    const stored: Record<string, unknown> = Object.fromEntries(
      Object.entries(document).filter(([k]) => !k.startsWith(EXACT_PREFIX)),
    );
    stored[ID_KEY] = document.id;
    for (const [name, field] of Object.entries(shape.fields)) {
      const value = document[name];
      if (field.type !== 'keyword' || value === undefined || value === null) {
        continue;
      }
      stored[`${EXACT_PREFIX}${name}`] = Array.isArray(value)
        ? value.map((v: unknown) => this._digest(v as SearchScalar))
        : this._digest(value as SearchScalar);
    }
    return stored;
  }

  /**
   * Writes every document of a collection again with the digests of its keywords, in batches,
   * after they were added to its schema.
   */
  private async _fillDigests(
    native: Client,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    log.info('the documents of an index are written again with the digests of their keywords', {
      engine: this.name,
      index,
    });
    const documents = native.collections(index).documents();
    const stream = await documents.exportStream();
    // Text, so a character split between two chunks is decoded whole.
    stream.setEncoding('utf8');
    let rest = '';
    let batch: Record<string, unknown>[] = [];
    const flush = async (): Promise<void> => {
      if (batch.length > 0) {
        const part = batch;
        batch = [];
        await documents.import(part, { action: 'upsert' });
      }
    };
    for await (const chunk of stream) {
      rest += String(chunk);
      const lines = rest.split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim() !== '') {
          batch.push(this._stored(JSON.parse(line) as SearchDocument, shape));
        }
      }
      if (batch.length >= BACKFILL_BATCH) {
        await flush();
      }
    }
    if (rest.trim() !== '') {
      batch.push(this._stored(JSON.parse(rest) as SearchDocument, shape));
    }
    await flush();
  }

  /** The digest of a keyword value (`EXACT_PREFIX`). */
  private _digest(value: SearchScalar): string {
    return createHash('sha256').update(String(value)).digest('hex');
  }

  /** A list of values of a filter expression. */
  private _listOf(values: readonly SearchScalar[]): string {
    return `[${values.map((v) => this._valueOf(v)).join(', ')}]`;
  }

  /** A value of a filter expression: a text in backticks, with `` ` `` and `\` escaped. */
  private _valueOf(value: SearchScalar): string {
    return typeof value === 'string'
      ? `\`${value.replaceAll('\\', '\\\\').replaceAll('`', '\\`')}\``
      : String(value);
  }
}
