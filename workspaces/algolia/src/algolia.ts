import {
  algoliasearch,
  type Algoliasearch,
  type IndexSettings,
  type SearchParamsObject,
} from 'algoliasearch';
import {
  SearchAuthenticationError,
  SearchEngine,
  SearchQueryError,
  SearchQuotaError,
  SearchSetup,
  SearchUnavailableError,
  searchMatcher,
  type SearchClause,
  type SearchDocument,
  type SearchErrorClass,
  type SearchIndexShape,
  type SearchPage,
  type SearchQuery,
  type SearchScalar,
  type SearchSetupOptions,
} from '@leyyo/search';

/** The options of `algoliasearch(appId, apiKey, options)`. */
type ClientOptions = NonNullable<Parameters<typeof algoliasearch>[2]>;

/** The options of `.algolia(...)`: the application, its key and the options of the client. */
export interface AlgoliaSearchClientOptions extends ClientOptions {
  /** The id of the Algolia application. */
  readonly appId: string;
  /** An API key with the rights to search, write, list, change settings of and delete indexes. */
  readonly apiKey: string;
}

/** Options an Algolia setup collects, by setup method. */
export interface AlgoliaSearchSetupOptions extends SearchSetupOptions {
  readonly algolia?: AlgoliaSearchClientOptions;
}

/** The setup of `AlgoliaSearchEngine`: `.search(...)`, `.algolia({ appId, apiKey })`, `.attach()`. */
export class AlgoliaSearchSetup extends SearchSetup<
  AlgoliaSearchEngine,
  AlgoliaSearchSetupOptions
> {
  /** The application, its key and the options of `algoliasearch(...)`, passed through; required. */
  algolia(options: AlgoliaSearchClientOptions): this {
    return this.set('algolia', options);
  }
}

/** The most hits Algolia gives for one search (its `paginationLimitedTo`). */
const WINDOW = 1000;

/**
 * An Algolia engine: `AlgoliaSearchEngine.create('docs').algolia({ appId, apiKey }).attach()`.
 * An index is an Algolia index: the `text` fields are its searchable attributes, the keyword,
 * boolean and array fields filter-only facets, numbers and dates (epoch milliseconds) numeric
 * attributes, the id its `objectID`. A query finds the records with every word of it, the last
 * also as a prefix, with Algolia's typo tolerance. Every write waits for its task, so it is
 * visible when the call returns. Algolia sorts only by relevance per query: a search with a
 * sort takes the first 1000 matches and sorts and pages them in the process.
 */
export class AlgoliaSearchEngine extends SearchEngine<Algoliasearch> {
  private readonly _options: AlgoliaSearchClientOptions;

  /** The setup of an Algolia engine. */
  static create(name?: string): AlgoliaSearchSetup {
    return new AlgoliaSearchSetup(name, (o, n) => new AlgoliaSearchEngine(n, o), ['algolia']);
  }

  protected constructor(name: string | undefined, options: Readonly<AlgoliaSearchSetupOptions>) {
    super('algolia', name, options.search?.timeoutMs);
    // attach() checks that .algolia(...) was called.
    this._options = options.algolia ?? { appId: '', apiKey: '' };
  }

  protected async open(): Promise<Algoliasearch> {
    const { appId, apiKey, ...options } = this._options;
    const client = algoliasearch(appId, apiKey, options);
    await client.listIndices({ hitsPerPage: 1 });
    return client;
  }

  protected shut(): Promise<void> {
    return Promise.resolve();
  }

  protected async check(native: Algoliasearch): Promise<void> {
    await native.listIndices({ hitsPerPage: 1 });
  }

  protected async existsIndex(native: Algoliasearch, index: string): Promise<boolean> {
    return native.indexExists({ indexName: index });
  }

  protected async makeIndex(
    native: Algoliasearch,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    await this._settle(native, index, shape);
  }

  protected async updateIndex(
    native: Algoliasearch,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    await this._settle(native, index, shape);
  }

  protected async removeIndex(native: Algoliasearch, index: string): Promise<void> {
    const { taskID } = await native.deleteIndex({ indexName: index });
    await native.waitForTask({ indexName: index, taskID });
  }

  protected async upsertDocuments(
    native: Algoliasearch,
    index: string,
    documents: readonly SearchDocument[],
  ): Promise<void> {
    await native.saveObjects({
      indexName: index,
      objects: documents.map((d) => ({ ...d, objectID: d.id })),
      waitForTasks: true,
    });
  }

  protected async fetchDocuments(
    native: Algoliasearch,
    index: string,
    ids: readonly string[],
  ): Promise<SearchDocument[]> {
    const { results } = await native.getObjects<Record<string, unknown>>({
      requests: ids.map((i) => ({ indexName: index, objectID: i })),
    });
    return results.flatMap((r) => (r === null ? [] : [this._documentOf(r)]));
  }

  protected async deleteDocuments(
    native: Algoliasearch,
    index: string,
    ids: readonly string[],
  ): Promise<void> {
    await native.deleteObjects({ indexName: index, objectIDs: [...ids], waitForTasks: true });
  }

  protected async countDocuments(native: Algoliasearch, index: string): Promise<number> {
    const result = await native.searchSingleIndex({
      indexName: index,
      searchParams: { query: '', hitsPerPage: 0, analytics: false },
    });
    return result.nbHits ?? 0;
  }

  protected async searchDocuments(
    native: Algoliasearch,
    index: string,
    query: SearchQuery,
  ): Promise<SearchPage> {
    if (query.query !== '' && !Object.values(query.shape.fields).some((f) => f.type === 'text')) {
      // Algolia searches every attribute of an index without searchable ones.
      return { items: [], total: 0 };
    }
    const params: SearchParamsObject = {
      query: query.query,
      queryType: 'prefixLast',
      removeWordsIfNoResults: 'none',
      attributesToHighlight: [],
      attributesToSnippet: [],
      analytics: false,
      ...(query.where.length === 0 ? {} : { filters: this._filtersOf(query.where) }),
    };
    if (query.orderBy.length === 0) {
      const result = await native.searchSingleIndex<Record<string, unknown>>({
        indexName: index,
        searchParams: { ...params, offset: query.offset, length: query.limit },
      });
      return {
        items: result.hits.map((h) => this._documentOf(h)),
        total: result.nbHits ?? result.hits.length,
      };
    }
    // Algolia sorts by relevance only; the matches of the window are sorted here.
    const result = await native.searchSingleIndex<Record<string, unknown>>({
      indexName: index,
      searchParams: { ...params, page: 0, hitsPerPage: WINDOW },
    });
    const page = searchMatcher.page(
      result.hits.map((h) => this._documentOf(h)),
      { ...query, where: [] },
    );
    return { items: page.items, total: result.nbHits ?? page.total };
  }

  protected errorClassOf(e: unknown): SearchErrorClass | undefined {
    if (!(e instanceof Error)) {
      return undefined;
    }
    if (e.name === 'RetryError') {
      // Every host failed or timed out.
      return SearchUnavailableError;
    }
    if (e.name === 'IndexNotFoundError') {
      return SearchQueryError;
    }
    const status = (e as { status?: unknown }).status;
    if (typeof status !== 'number') {
      return undefined;
    }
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

  /** Brings the settings of an index to the shape and waits until they apply. */
  private async _settle(
    native: Algoliasearch,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    const { taskID } = await native.setSettings({
      indexName: index,
      indexSettings: this._settingsOf(shape),
    });
    await native.waitForTask({ indexName: index, taskID });
  }

  /** The settings of an index of the shape. */
  private _settingsOf(shape: SearchIndexShape): IndexSettings {
    const searchable: string[] = [];
    const facets: string[] = ['filterOnly(id)'];
    for (const [name, field] of Object.entries(shape.fields)) {
      if (field.type === 'text') {
        searchable.push(name);
      }
      if (field.type === 'keyword' || field.type === 'boolean' || field.isArray) {
        facets.push(`filterOnly(${name})`);
      }
    }
    return {
      searchableAttributes: searchable,
      attributesForFaceting: facets,
      queryType: 'prefixLast',
      removeWordsIfNoResults: 'none',
      paginationLimitedTo: WINDOW,
    };
  }

  /** The clauses in Algolia's filter syntax, joined with AND. */
  private _filtersOf(where: readonly SearchClause[]): string {
    return where.map((c) => this._filterOf(c)).join(' AND ');
  }

  /** One clause in Algolia's filter syntax. */
  private _filterOf(clause: SearchClause): string {
    const { name, op, values } = clause;
    const isNumeric = clause.type === 'number' || clause.type === 'date';
    const equal = (v: SearchScalar): string =>
      isNumeric ? `${name} = ${String(v)}` : `${name}:${this._valueOf(v)}`;
    const any = (): string => `(${values.map(equal).join(' OR ')})`;
    const none = (): string => values.map((v) => `NOT ${equal(v)}`).join(' AND ');
    const [first, second] = values;
    switch (op) {
      case 'eq':
        return equal(first ?? '');
      case 'not-eq':
      case 'not-in':
      case 'not-intersects':
        return none();
      case 'in':
      case 'intersects':
        return any();
      case 'includes':
        return values.map(equal).join(' AND ');
      case 'gt':
        return `${name} > ${String(first)}`;
      case 'gte':
        return `${name} >= ${String(first)}`;
      case 'lt':
        return `${name} < ${String(first)}`;
      case 'lte':
        return `${name} <= ${String(first)}`;
      case 'between':
        return `${name}:${String(first)} TO ${String(second)}`;
    }
  }

  /** A facet value in Algolia's filter syntax: booleans bare, texts quoted. */
  private _valueOf(value: SearchScalar): string {
    if (typeof value === 'boolean' || typeof value === 'number') {
      return String(value);
    }
    return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
  }

  /** A document of a record: `objectID` and Algolia's own `_` attributes left out. */
  private _documentOf(record: Record<string, unknown>): SearchDocument {
    const document: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(record)) {
      if (key !== 'objectID' && !key.startsWith('_')) {
        document[key] = value;
      }
    }
    return document as unknown as SearchDocument;
  }
}
