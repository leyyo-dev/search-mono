import {
  SearchIndexClient,
  AzureKeyCredential,
  type SearchClient,
  type SearchField as AzureField,
  type SearchIndexClientOptions,
  type SearchOptions as AzureSearchOptions,
} from '@azure/search-documents';
import { DeveloperError, type HookSet } from '@leyyo/core';
import {
  SearchAuthenticationError,
  SearchBase,
  SearchQueryError,
  SearchQuotaError,
  SearchSetup,
  SearchUnavailableError,
  searchMatcher,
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
} from '@leyyo/search';
import {
  SearchAzureConfig,
  type SearchAzureConf,
  type SearchAzureOptions,
} from './config/azure.config.ts';

/**
 * The library's own options of `.native(...)`: the options of the clients (retries, proxy, user
 * agent, the API version, an HTTP client of its own, ...). The service and its credential are the
 * options'.
 */
export type SearchAzureNative = SearchIndexClientOptions;

/**
 * The setup of `SearchAzure`: `.configure(...)`, `.native(...)` with the options of the clients,
 * `.attach()`.
 */
export class SearchAzureSetup extends SearchSetup<
  SearchAzure,
  SearchAzureOptions,
  SearchAzureConf,
  SearchAzureNative
> {}

/** A document as Azure keeps it. */
type AzureRecord = Record<string, unknown>;

/** What the hidden field of a document keeps as JSON. */
interface Kept {
  /** The fields the index does not declare. */
  readonly fields?: Record<string, unknown>;
  /** The declared array fields that hold an empty array (Azure gives back `[]` for a missing one). */
  readonly empty?: readonly string[];
}

/**
 * The hidden field of every index: the fields a document has and the index does not declare, as
 * JSON (Azure keeps only declared fields). Longer than a Leyyo field name may be, so it never
 * clashes with one.
 */
const KEPT = 'leyyo_kept_fields_of_the_document_that_the_index_does_not_declare_as_json';
/** The most ids one call of `get` asks for. */
const GET_CHUNK = 1000;
/** The separators `search.in` may use, the first one no value contains. */
const SEPARATORS = [',', '|', ';', '~', '^', '\t'];

/**
 * An Azure AI Search engine: `SearchAzure.create().configure(SEARCH_AZURE_CONFIG).attach()` reads
 * `SEARCH_AZURE_*`, `.configure({ endpoint, apiKey })` or `.configure({ endpoint, credential })`
 * takes the options. An index is an Azure index, named with `-` for `_`: `id` its key, the `text`
 * fields searchable, the others filterable and (when not arrays) sortable, dates as `Edm.Int64`
 * epoch milliseconds. A query finds the documents with every word of it, the last also as a
 * prefix (Lucene syntax). Azure indexes in near real time: a write shows in reads and searches
 * about a second after the call returns.
 */
export class SearchAzure extends SearchBase<
  SearchIndexClient,
  SearchAzureOptions,
  SearchAzureConf
> {
  private readonly _library: SearchAzureNative;
  private readonly _clients = new Map<string, SearchClient<AzureRecord>>();

  /** The setup of an Azure AI Search engine. */
  static create(name?: string): SearchAzureSetup {
    return new SearchAzureSetup(
      name,
      (settings, n, library, hooks) => new SearchAzure(n, settings, library, hooks),
      SearchAzureConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SearchSettings<SearchAzureOptions, SearchAzureConf>,
    library: SearchAzureNative | undefined,
    hooks: HookSet<SearchHook> | undefined,
  ) {
    super('azure', name, settings, library, hooks);
    this._library = library ?? {};
  }

  /**
   * Creates the client with the endpoint and the credential of the options and `.native(...)`.
   * @throws {DeveloperError} `leyyo.search.azure.missing-credential` without `apiKey` and
   * `credential`, `leyyo.search.azure.repeated-credential` with both.
   */
  protected async open(): Promise<SearchIndexClient> {
    const { endpoint, apiKey, credential } = this.resolved();
    if (apiKey === undefined && credential === undefined) {
      throw new DeveloperError(
        'leyyo.search.azure.missing-credential',
        'An Azure AI Search engine needs apiKey or credential',
        {
          engine: this.name,
          hint: 'Azure AI Search accepts every call only with an admin key or a token credential; the engine has neither.',
          fix: `Give the "${this.name}" engine one of the two: SEARCH_AZURE_API_KEY in the config (or .configure({ endpoint, apiKey })), or .configure({ endpoint, credential: new DefaultAzureCredential() }) in code.`,
        },
      );
    }
    if (apiKey !== undefined && credential !== undefined) {
      throw new DeveloperError(
        'leyyo.search.azure.repeated-credential',
        'An Azure AI Search engine takes apiKey or credential, not both',
        {
          engine: this.name,
          hint: 'The client authenticates one way; with both it would be unclear which one the calls use.',
          fix: `Keep one on the "${this.name}" engine: remove apiKey (and SEARCH_AZURE_API_KEY) to use the credential, or remove credential from .configure(...) to use the key.`,
        },
      );
    }
    const client = new SearchIndexClient(
      endpoint,
      credential ?? new AzureKeyCredential(apiKey ?? ''),
      this._library,
    );
    await client.getServiceStatistics();
    return client;
  }

  protected shut(): Promise<void> {
    this._clients.clear();
    return Promise.resolve();
  }

  protected async check(native: SearchIndexClient): Promise<void> {
    await native.getServiceStatistics();
  }

  protected async existsIndex(native: SearchIndexClient, index: string): Promise<boolean> {
    try {
      await native.getIndex(this._azureNameOf(index));
      return true;
    } catch (e) {
      if (this._statusOf(e) === 404) {
        return false;
      }
      throw e;
    }
  }

  protected async makeIndex(
    native: SearchIndexClient,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    await native.createIndex({ name: this._azureNameOf(index), fields: this._fieldsOf(shape) });
  }

  protected async updateIndex(
    native: SearchIndexClient,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    // Azure never drops a field: the fields of the index stay, the declared ones are set again
    // (a changed type fails) and the new ones added.
    const existing = await native.getIndex(this._azureNameOf(index));
    const wanted = this._fieldsOf(shape);
    const names = new Set(wanted.map((f) => f.name));
    await native.createOrUpdateIndex({
      ...existing,
      fields: [...existing.fields.filter((f) => !names.has(f.name)), ...wanted],
    });
  }

  protected async removeIndex(native: SearchIndexClient, index: string): Promise<void> {
    this._clients.delete(index);
    await native.deleteIndex(this._azureNameOf(index));
  }

  protected async upsertDocuments(
    native: SearchIndexClient,
    index: string,
    documents: readonly SearchDocument[],
    shape: SearchIndexShape,
  ): Promise<void> {
    // An upload replaces every field of a known document; a merge would keep the old ones.
    await this._clientOf(native, index).uploadDocuments(
      documents.map((d) => this._recordOf(shape, d)),
      { throwOnAnyFailure: true },
    );
  }

  protected async fetchDocuments(
    native: SearchIndexClient,
    index: string,
    ids: readonly string[],
  ): Promise<SearchDocument[]> {
    const client = this._clientOf(native, index);
    const found: SearchDocument[] = [];
    for (let start = 0; start < ids.length; start += GET_CHUNK) {
      const chunk = ids.slice(start, start + GET_CHUNK);
      const result = await client.search('*', {
        filter: this._inOf('id', chunk),
        top: chunk.length,
      });
      for await (const { document } of result.results) {
        found.push(this._documentOf(document));
      }
    }
    return found;
  }

  protected async deleteDocuments(
    native: SearchIndexClient,
    index: string,
    ids: readonly string[],
  ): Promise<void> {
    await this._clientOf(native, index).deleteDocuments('id', [...ids], {
      throwOnAnyFailure: true,
    });
  }

  protected async countDocuments(native: SearchIndexClient, index: string): Promise<number> {
    return this._clientOf(native, index).getDocumentsCount();
  }

  protected async searchDocuments(
    native: SearchIndexClient,
    index: string,
    query: SearchQuery,
  ): Promise<SearchPage> {
    const words = searchMatcher.words(query.query);
    const textFields = Object.entries(query.shape.fields)
      .filter(([, f]) => f.type === 'text')
      .map(([name]) => name);
    if (words.length > 0 && textFields.length === 0) {
      return { items: [], total: 0 };
    }
    const result = await this._clientOf(native, index).search(
      this._textOf(words),
      this._optionsOf(query, words.length > 0 ? textFields : undefined),
    );
    const items: SearchDocument[] = [];
    for await (const { document } of result.results) {
      items.push(this._documentOf(document));
    }
    return { items, total: result.count ?? items.length };
  }

  protected errorClassOf(e: unknown): SearchErrorClass | undefined {
    if (!(e instanceof Error)) {
      return undefined;
    }
    const status = this._statusOf(e);
    if (status === undefined) {
      // A RestError without a status: the request never got an answer.
      return e.name === 'RestError' || e.name === 'AbortError' ? SearchUnavailableError : undefined;
    }
    if (status === 401 || status === 403) {
      return SearchAuthenticationError;
    }
    if (status === 429) {
      return SearchQuotaError;
    }
    if (status >= 500) {
      return SearchUnavailableError;
    }
    return status >= 400 || status === 207 ? SearchQueryError : undefined;
  }

  /** The search client of an index, made once per connection. */
  private _clientOf(native: SearchIndexClient, index: string): SearchClient<AzureRecord> {
    let client = this._clients.get(index);
    if (client === undefined) {
      client = native.getSearchClient<AzureRecord>(this._azureNameOf(index));
      this._clients.set(index, client);
    }
    return client;
  }

  /**
   * The name of an index in Azure: a Leyyo name with `-` for `_`, since Azure allows lowercase
   * letters, digits and dashes only. Leyyo names have no dashes, so no two of them meet.
   */
  private _azureNameOf(index: string): string {
    return index.replaceAll('_', '-');
  }

  /** The HTTP status of an error of the SDK, when it has one. */
  private _statusOf(e: unknown): number | undefined {
    const status = (e as { statusCode?: unknown } | null)?.statusCode;
    return typeof status === 'number' ? status : undefined;
  }

  /** The Azure fields of a shape: the key `id`, the declared fields and the hidden one. */
  private _fieldsOf(shape: SearchIndexShape): AzureField[] {
    const fields: AzureField[] = [
      {
        name: 'id',
        type: 'Edm.String',
        key: true,
        searchable: false,
        filterable: true,
        sortable: true,
        facetable: false,
      },
    ];
    for (const [name, field] of Object.entries(shape.fields)) {
      fields.push(this._fieldOf(name, field));
    }
    fields.push({
      name: KEPT,
      type: 'Edm.String',
      searchable: false,
      filterable: false,
      sortable: false,
      facetable: false,
    });
    return fields;
  }

  /** The Azure field of a declared field. */
  private _fieldOf(name: string, field: SearchField): AzureField {
    const scalar = (
      {
        text: 'Edm.String',
        keyword: 'Edm.String',
        number: 'Edm.Double',
        boolean: 'Edm.Boolean',
        date: 'Edm.Int64',
      } as const
    )[field.type];
    const isText = field.type === 'text';
    return {
      name,
      type: field.isArray ? `Collection(${scalar})` : scalar,
      searchable: isText,
      filterable: !isText,
      sortable: !isText && !field.isArray && field.type !== 'boolean',
      facetable: false,
    };
  }

  /**
   * A document as Azure keeps it: the declared fields as they are, the others and the names of
   * empty arrays as JSON in the hidden field.
   */
  private _recordOf(shape: SearchIndexShape, document: SearchDocument): AzureRecord {
    const record: AzureRecord = {};
    const fields: Record<string, unknown> = {};
    const empty: string[] = [];
    for (const [name, value] of Object.entries(document)) {
      if (name === 'id' || shape.fields[name] !== undefined) {
        record[name] = value;
        if (Array.isArray(value) && value.length === 0) {
          empty.push(name);
        }
      } else {
        fields[name] = value;
      }
    }
    const kept: Kept = {
      ...(Object.keys(fields).length === 0 ? {} : { fields }),
      ...(empty.length === 0 ? {} : { empty }),
    };
    if (Object.keys(kept).length > 0) {
      record[KEPT] = JSON.stringify(kept);
    }
    return record;
  }

  /**
   * A document of an Azure record: fields without a value and empty arrays Leyyo was not given
   * left out, the kept fields put back.
   */
  private _documentOf(record: AzureRecord): SearchDocument {
    const raw = record[KEPT];
    const kept: Kept = typeof raw === 'string' ? (JSON.parse(raw) as Kept) : {};
    const empty = new Set(kept.empty ?? []);
    const document: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(record)) {
      if (name === KEPT || name.startsWith('@') || value === null || value === undefined) {
        continue;
      }
      if (Array.isArray(value) && value.length === 0 && !empty.has(name)) {
        continue;
      }
      document[name] = value;
    }
    return { ...kept.fields, ...document } as SearchDocument;
  }

  /** The search text in Lucene syntax: every word required, the last one also as a prefix. */
  private _textOf(words: readonly string[]): string {
    if (words.length === 0) {
      return '*';
    }
    // The words are runs of letters and digits, so nothing in them needs escaping.
    return words.map((w, i) => `+${w}${i === words.length - 1 ? '*' : ''}`).join(' ');
  }

  /** The options of a search: the mode, the fields, the filter, the sort and the page. */
  private _optionsOf(
    query: SearchQuery,
    searchFields: readonly string[] | undefined,
  ): AzureSearchOptions<AzureRecord> {
    return {
      queryType: 'full',
      searchMode: 'all',
      includeTotalCount: true,
      skip: query.offset,
      top: query.limit,
      ...(searchFields === undefined ? {} : { searchFields: [...searchFields] }),
      ...(query.where.length === 0
        ? {}
        : {
            filter: query.where
              .map((f) =>
                this.foldFilter(f, {
                  leaf: (c) => this._filterOf(c),
                  and: (parts) => `(${parts.join(' and ')})`,
                  or: (parts) => `(${parts.join(' or ')})`,
                }),
              )
              .join(' and '),
          }),
      ...(query.orderBy.length === 0
        ? {}
        : { orderBy: query.orderBy.map((o) => `${o.name} ${o.direction}`) }),
    };
  }

  /**
   * One clause as an OData filter. The base gives an array field only the array operators and
   * the other fields only the others.
   */
  private _filterOf(clause: SearchClause): string {
    const { name, op, values } = clause;
    const [first, second] = values;
    const value = this._literalOf(first ?? '');
    const any = (inner: string): string => `${name}/any(t: ${inner})`;
    switch (op) {
      case 'eq':
        return `${name} eq ${value}`;
      case 'not-eq':
        return `${name} ne ${value}`;
      case 'gt':
        return `${name} gt ${value}`;
      case 'gte':
        return `${name} ge ${value}`;
      case 'lt':
        return `${name} lt ${value}`;
      case 'lte':
        return `${name} le ${value}`;
      case 'between':
        return `(${name} ge ${value} and ${name} le ${this._literalOf(second ?? '')})`;
      case 'in':
        return this._inOf(name, values);
      case 'not-in':
        return `not ${this._inOf(name, values)}`;
      case 'includes':
        return `(${values.map((v) => any(`t eq ${this._literalOf(v)}`)).join(' and ')})`;
      case 'intersects':
        return any(this._inOf('t', values));
      case 'not-intersects':
        return `not ${any(this._inOf('t', values))}`;
      // A collection without items is null or empty.
      case 'null':
        return clause.isArray ? `not ${name}/any()` : `${name} eq null`;
      case 'not-null':
        return clause.isArray ? `${name}/any()` : `${name} ne null`;
      // Not in filterOps: OData filters have no prefix or pattern of a text.
      case 'starts':
      case 'contains':
      case 'matches':
        return 'false';
    }
  }

  /** Every operator but the text ones: OData filters have no prefix or pattern of a text. */
  override get filterOps(): readonly SearchFilterOp[] {
    return SearchFilterOpItems.filter((o) => o !== 'starts' && o !== 'contains' && o !== 'matches');
  }

  /**
   * Whether a field is one of the values: `search.in` for texts (with a separator none of them
   * contains), an `or` group otherwise.
   */
  private _inOf(name: string, values: readonly SearchScalar[]): string {
    const texts = values.filter((v) => typeof v === 'string');
    const separator = SEPARATORS.find((s) => !texts.some((v) => v.includes(s)));
    if (texts.length === values.length && separator !== undefined) {
      const list = texts.join(separator).replaceAll("'", "''");
      return `search.in(${name}, '${list}', '${separator}')`;
    }
    return `(${values.map((v) => `${name} eq ${this._literalOf(v)}`).join(' or ')})`;
  }

  /** A value as an OData literal: texts quoted, numbers and booleans bare. */
  private _literalOf(value: SearchScalar): string {
    return typeof value === 'string' ? `'${value.replaceAll("'", "''")}'` : String(value);
  }
}
