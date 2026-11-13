import { logger, type HookSet } from '@leyyo/core';
import {
  Client,
  Errors,
  type CollectionFieldSchema,
  type CollectionDropFieldSchema,
  type ConfigurationOptions,
  type FieldType,
  type SearchParams,
} from 'typesense';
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
  type SearchField,
  type SearchIndexShape,
  type SearchPage,
  type SearchQuery,
  type SearchScalar,
  type SearchSettings,
  type SearchHook,
  SearchFilterOpItems,
  type SearchFilterOp,
  SEARCH_FACET_VALUES,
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

const log = logger.named('leyyo.search.typesense');

/** The keys of the client's options that the options of the engine set. */
const OWN_KEYS = ['apiKey', 'nodes', 'masterNode', 'readReplicaNodes'] as const;

/**
 * The field that keeps a copy of the id: Typesense cannot sort by its own `id`. A declared field
 * never starts with `_`.
 */
const ID_KEY = '_id';

/** The most documents a search gives at once. */
const MAX_PAGE = 250;

/**
 * A Typesense engine: `SearchTypesense.create().configure(SEARCH_TYPESENSE_CONFIG).attach()` reads
 * `SEARCH_TYPESENSE_*`, `.configure({ nodes, apiKey })` takes the options. An index is a Typesense
 * collection: every declared field is in its schema as optional, with a copy of the id in `_id`
 * to sort by; undeclared fields are kept without being indexed. A query needs every one of its
 * words, the last one as a prefix; Typesense's typo tolerance stays on. A search sorts by at most
 * three keys, `id` among them.
 */
export class SearchTypesense extends SearchBase<Client, SearchTypesenseOptions> {
  override readonly hasFacets: boolean = true;
  private readonly _library: SearchTypesenseNative;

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
  }

  /** Creates the client; the nodes and the API key of the options win over `.native(...)`. */
  protected async open(): Promise<Client> {
    const { nodes, apiKey } = this.resolved();
    for (const key of OWN_KEYS) {
      if ((this._library as Partial<ConfigurationOptions>)[key] !== undefined) {
        log.warn(`${key} of .native(...) is overridden by the options`, { engine: this.name });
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
      throw new SearchUnavailableError({ engine: this.name, op: 'ping', reason: 'not-ok' });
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
      ],
    });
  }

  protected async updateIndex(
    native: Client,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    const { fields } = await native.collections(index).retrieve();
    const known = new Map(fields.map((f) => [f.name, f]));
    const changes: (CollectionFieldSchema | CollectionDropFieldSchema)[] = [];
    if (!known.has(ID_KEY)) {
      changes.push({ name: ID_KEY, type: 'string', sort: true, optional: true });
    }
    for (const [name, field] of Object.entries(shape.fields)) {
      const wanted = this._fieldOf(name, field);
      const current = known.get(name);
      if (current?.type === wanted.type && current.sort === (wanted.sort ?? current.sort)) {
        continue;
      }
      if (current !== undefined) {
        changes.push({ name, drop: true });
      }
      changes.push(wanted);
    }
    if (changes.length > 0) {
      await native.collections(index).update({ fields: changes });
    }
  }

  protected async removeIndex(native: Client, index: string): Promise<void> {
    await native.collections(index).delete();
  }

  protected async upsertDocuments(
    native: Client,
    index: string,
    documents: readonly SearchDocument[],
  ): Promise<void> {
    await native
      .collections(index)
      .documents()
      .import(
        documents.map((d) => ({ ...d, [ID_KEY]: d.id })),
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
        filter_by: `${ID_KEY}:=${this._listOf(part)}`,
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
      .delete({ filter_by: `${ID_KEY}:=${this._listOf(ids)}` });
  }

  protected async countDocuments(native: Client, index: string): Promise<number> {
    return (await native.collections(index).retrieve()).num_documents;
  }

  protected async searchDocuments(
    native: Client,
    index: string,
    query: SearchQuery,
  ): Promise<SearchPage> {
    const texts = Object.entries(query.shape.fields)
      .filter(([, f]) => f.type === 'text')
      .map(([n]) => n);
    if (query.query !== '' && texts.length === 0) {
      // Nothing is searched; still fail on a missing index.
      await native.collections(index).retrieve();
      return { items: [], total: 0 };
    }
    return this._search(native, index, {
      q: query.query === '' ? '*' : query.query,
      ...(query.query === ''
        ? {}
        : { query_by: texts.join(','), prefix: true, drop_tokens_threshold: 0 }),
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
    if (e instanceof Errors.ImportError) {
      return SearchQueryError;
    }
    if (e instanceof Errors.TypesenseError) {
      const status = e.httpStatus;
      if (status === 401 || status === 403) {
        return SearchAuthenticationError;
      }
      if (status === 429) {
        return SearchQuotaError;
      }
      if (status !== undefined && status >= 400 && status < 500) {
        return SearchQueryError;
      }
      return status !== undefined && status >= 500 ? SearchUnavailableError : undefined;
    }
    // A request that got no answer (refused, reset, timed out) is an error of axios.
    return (e as { isAxiosError?: unknown } | null)?.isAxiosError === true
      ? SearchUnavailableError
      : undefined;
  }

  /** Runs a search and gives the documents without the copy of the id. */
  private async _search(
    native: Client,
    index: string,
    params: SearchParams<SearchDocument>,
  ): Promise<SearchPage> {
    const result = await native.collections<SearchDocument>(index).documents().search(params);
    return {
      items: (result.hits ?? []).map(
        (h) =>
          Object.fromEntries(
            Object.entries(h.document).filter(([k]) => k !== ID_KEY),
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
      // Keywords and booleans are counted as facets.
      ...(field.type === 'keyword' || field.type === 'boolean' ? { facet: true } : {}),
    };
  }

  /** A clause as a `filter_by` expression of Typesense. */
  private _filterOf(clause: SearchClause): string {
    const { op, values } = clause;
    const name = clause.name === 'id' ? ID_KEY : clause.name;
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
