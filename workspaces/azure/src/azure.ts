import type {
  SearchIndexClient,
  SearchClient,
  SearchIndexClientOptions,
  SearchIndex as AzureIndex,
  SimpleField,
  SearchOptions as AzureSearchOptions,
} from '@azure/search-documents';
import { DeveloperError, type HookSet, networkErrors, transportPolicy } from '@leyyo/core';
import {
  SearchBase,
  SearchQueryError,
  SearchSetup,
  SearchTimeoutError,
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
  type SearchLanguage,
  SearchFilterOpItems,
  type SearchFilterOp,
} from '@leyyo/search';
import { azureCredentials } from '@leyyo/cloud-azure';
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
/** The Lucene analyzer of each language; Portuguese is the one of Portugal. */
const ANALYZERS: Readonly<Record<SearchLanguage, string>> = {
  en: 'en.lucene',
  tr: 'tr.lucene',
  de: 'de.lucene',
  fr: 'fr.lucene',
  es: 'es.lucene',
  it: 'it.lucene',
  pt: 'pt-PT.lucene',
  nl: 'nl.lucene',
  ru: 'ru.lucene',
};
/** The scoring profile of the weights of text fields, the default one of an index that has it. */
const WEIGHTS_PROFILE = 'leyyo-weights';
/** The end of the name of an index's synonym map: `{index}-synonyms`. */
const SYNONYMS_SUFFIX = '-synonyms';
/** The shortest words that may have one typo, and two. */
const ONE_TYPO = 4;
const TWO_TYPOS = 8;
/** The most ids one call of `get` asks for. */
const GET_CHUNK = 1000;
/** The separators `search.in` may use, the first one no value contains. */
const SEPARATORS = [',', '|', ';', '~', '^', '\t'];

/**
 * An Azure AI Search engine: `SearchAzure.create().configure(SEARCH_AZURE_CONFIG).attach()` reads
 * `SEARCH_AZURE_*`, `.configure({ endpoint, apiKey })` or `.configure({ endpoint, credential })`
 * takes the options; without a key or a credential the Entra ID options of `@leyyo/cloud-azure`
 * (or `DefaultAzureCredential`) authenticate. An index is an Azure index, named with `-` for `_`: `id` its key, the `text`
 * fields searchable, the others filterable and (when not arrays) sortable, dates as `Edm.Int64`
 * epoch milliseconds. A query finds the documents with every word of it, the last also as a
 * prefix (Lucene syntax). Azure indexes in near real time: a write shows in reads and searches
 * about a second after the call returns. A text field with a language has its Lucene analyzer;
 * the weights of text fields are the default scoring profile; the synonyms are a synonym map of
 * the index; with typos on a word also matches as a fuzzy term.
 */
export class SearchAzure extends SearchBase<
  SearchIndexClient,
  SearchAzureOptions,
  SearchAzureConf
> {
  private readonly _library: SearchAzureNative;
  private readonly _clients = new Map<string, SearchClient<AzureRecord>>();
  /** The text weights of a scoring profile (`leyyo-weights`), the default one of the index. */
  override readonly hasFieldWeights: boolean = true;
  /** A synonym map of the index (`{index}-synonyms`), each group a line of equal words. */
  override readonly hasSynonyms: boolean = true;
  /** Fuzzy terms (`~1`, `~2`) of the words of a query when on; Azure has none by default. */
  override readonly hasTypoSettings: boolean = true;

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
    // Options given in code are checked at attach; a config section when it is read.
    if ('options' in settings) {
      this._checkTransport(settings.options);
    }
  }

  /**
   * The options of the config, checked by the transport policy when they are read (at start).
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  protected override toOptions(values: SearchAzureConf): SearchAzureOptions {
    this._checkTransport(values);
    return values;
  }

  /**
   * Reports the connection to the transport policy of `@leyyo/core` (common-1660): off loopback the
   * `endpoint` is `https://` (`allowInsecureConnection` of `.native(...)` only lets the SDK call an
   * `http://` one), unless the engine has an exception (`insecure`).
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  private _checkTransport(options: SearchAzureOptions): void {
    transportPolicy.check({
      kind: 'azure-search',
      name: this.name,
      address: options.endpoint,
      tls: /^https:/i.test(options.endpoint) ? 'verified' : 'none',
      hasCredentials: true,
      insecure: options.insecure,
      setting: 'SEARCH_AZURE_ENDPOINT (https://), or SEARCH_AZURE_INSECURE_REASON',
    });
  }

  /** Every language of the spec, each with its Lucene analyzer. */
  override get languages(): readonly SearchLanguage[] {
    return Object.keys(ANALYZERS) as SearchLanguage[];
  }

  /**
   * Creates the client with the endpoint and the credential of the options and `.native(...)`:
   * the `credential` of the code, else the admin key `apiKey`, else the Entra ID credentials of
   * `@leyyo/cloud-azure` (`DefaultAzureCredential` without a source).
   * @throws {DeveloperError} `leyyo.search.azure.repeated-credential` with more than one of
   * `credential`, `apiKey` and an Entra ID source; `leyyo.cloud.azure.*` when the Entra ID options
   * don't fit together.
   */
  protected async open(): Promise<SearchIndexClient> {
    const options = this.resolved();
    const { endpoint, apiKey, credential } = options;
    const given = [
      credential === undefined ? undefined : 'credential',
      apiKey === undefined ? undefined : 'apiKey',
      azureCredentials.hasSource(options) ? 'entra-id' : undefined,
    ].filter((i) => i !== undefined);
    if (given.length > 1) {
      throw new DeveloperError(
        'leyyo.search.azure.repeated-credential',
        'An Azure AI Search engine takes one credential: credential, apiKey or Entra ID options',
        {
          connection: this.name,
          driver: this.tech,
          given,
          hint: 'The client authenticates one way; with more it would be unclear which one the calls use.',
          fix: `Keep one on the "${this.name}" engine: credential in .configure(...), SEARCH_AZURE_API_KEY, or the Entra ID options (SEARCH_AZURE_CLIENT_SECRET, _CLIENT_CERTIFICATE_PATH, _FEDERATED_TOKEN_FILE, _MANAGED_IDENTITY_CLIENT_ID).`,
        },
      );
    }
    // Loaded on the first open: an application whose engine never opens never loads the SDK.
    const { SearchIndexClient, AzureKeyCredential } = await import('@azure/search-documents');
    const client = new SearchIndexClient(
      endpoint,
      credential ??
        (apiKey === undefined
          ? azureCredentials.credentialOf(options)
          : new AzureKeyCredential(apiKey)),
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
    // The synonym map comes first: a field cannot name a map that does not exist.
    await this._putSynonymMap(native, index, shape);
    await native.createIndex({
      name: this._azureNameOf(index),
      fields: this._fieldsOf(index, shape),
      ...this._profileOf(shape),
    });
  }

  protected async updateIndex(
    native: SearchIndexClient,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    // Azure never drops a field: the fields of the index stay, the declared ones are set again
    // (a changed type fails) and the new ones added. The analyzer of a field never changes, so a
    // field keeps the one it has.
    const existing = await native.getIndex(this._azureNameOf(index));
    const map = this._synonymMapOf(index);
    const known = new Map(existing.fields.map((f) => [f.name, f as SimpleField]));
    const hadSynonyms = [...known.values()].some((f) => f.synonymMapNames?.includes(map));
    await this._putSynonymMap(native, index, shape);
    const wanted = this._fieldsOf(index, shape).map((f): SimpleField => {
      const current = known.get(f.name);
      if (current === undefined) {
        return f;
      }
      if (current.analyzerName !== f.analyzerName) {
        this.warnKeptLanguage(index, f.name, shape.fields[f.name]?.language, current.analyzerName);
      }
      const kept = { ...f };
      delete kept.analyzerName;
      return current.analyzerName === undefined
        ? kept
        : { ...kept, analyzerName: current.analyzerName };
    });
    const names = new Set(wanted.map((f) => f.name));
    const profile = this._profileOf(shape);
    const updated: AzureIndex = {
      ...existing,
      fields: [...existing.fields.filter((f) => !names.has(f.name)), ...wanted],
      scoringProfiles: [
        ...(existing.scoringProfiles ?? []).filter((p) => p.name !== WEIGHTS_PROFILE),
        ...(profile.scoringProfiles ?? []),
      ],
    };
    const fallback =
      existing.defaultScoringProfile === WEIGHTS_PROFILE
        ? undefined
        : existing.defaultScoringProfile;
    const defaultProfile = profile.defaultScoringProfile ?? fallback;
    // A PUT replaces the index, so a missing default profile is none.
    delete updated.defaultScoringProfile;
    if (defaultProfile !== undefined) {
      updated.defaultScoringProfile = defaultProfile;
    }
    await native.createOrUpdateIndex(updated);
    if (hadSynonyms && shape.synonyms.length === 0) {
      await native.deleteSynonymMap(map);
    }
  }

  protected async removeIndex(native: SearchIndexClient, index: string): Promise<void> {
    this._clients.delete(index);
    await native.deleteIndex(this._azureNameOf(index));
    try {
      await native.deleteSynonymMap(this._synonymMapOf(index));
    } catch (e) {
      // An index without synonyms has no map.
      if (this._statusOf(e) !== 404) {
        throw e;
      }
    }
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
      const abortSignal = this.callSignal;
      const result = await client.search('*', {
        ...(abortSignal === undefined ? {} : { abortSignal }),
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
    const abortSignal = this.callSignal;
    return this._clientOf(native, index).getDocumentsCount(
      abortSignal === undefined ? {} : { abortSignal },
    );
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
      this._textOf(words, query.shape),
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
      // A request without an answer: a try that ran out of its time (`AbortError` of the
      // pipeline's timeout) fails the call only; the server unreachable or the connection broken
      // (`REQUEST_SEND_ERROR` or a network code) is unavailable; any other one (a body that cannot
      // be parsed, a bad option) fails the call only.
      if (e.name === 'AbortError') {
        return SearchTimeoutError;
      }
      const code = (e as { code?: unknown }).code;
      return e.name === 'RestError' && (code === 'REQUEST_SEND_ERROR' || networkErrors.isNetwork(e))
        ? SearchUnavailableError
        : undefined;
    }
    return status === 207 ? SearchQueryError : this.classOfStatus(status);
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

  /** The name of the synonym map of an index. */
  private _synonymMapOf(index: string): string {
    return `${this._azureNameOf(index)}${SYNONYMS_SUFFIX}`;
  }

  /**
   * Writes the synonym map of an index with synonyms (Solr format: a line of equal words per
   * group); does nothing without them.
   */
  private async _putSynonymMap(
    native: SearchIndexClient,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    if (shape.synonyms.length > 0) {
      await native.createOrUpdateSynonymMap({
        name: this._synonymMapOf(index),
        synonyms: shape.synonyms.map((g) => g.join(', ')),
      });
    }
  }

  /**
   * The scoring profile of the weights and the default profile, when a text field weighs other
   * than 1; none otherwise.
   */
  private _profileOf(
    shape: SearchIndexShape,
  ): Pick<AzureIndex, 'scoringProfiles' | 'defaultScoringProfile'> {
    const texts = Object.entries(shape.fields).filter(([, f]) => f.type === 'text');
    if (texts.every(([, f]) => f.weight === 1)) {
      return {};
    }
    return {
      scoringProfiles: [
        {
          name: WEIGHTS_PROFILE,
          textWeights: { weights: Object.fromEntries(texts.map(([n, f]) => [n, f.weight])) },
        },
      ],
      defaultScoringProfile: WEIGHTS_PROFILE,
    };
  }

  /** The Azure fields of a shape: the key `id`, the declared fields and the hidden one. */
  private _fieldsOf(index: string, shape: SearchIndexShape): SimpleField[] {
    const fields: SimpleField[] = [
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
    const synonyms = shape.synonyms.length === 0 ? [] : [this._synonymMapOf(index)];
    for (const [name, field] of Object.entries(shape.fields)) {
      fields.push(this._fieldOf(name, field, synonyms));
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

  /** The Azure field of a declared field; a text one with its analyzer and synonym map. */
  private _fieldOf(name: string, field: SearchField, synonyms: readonly string[]): SimpleField {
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
      ...(field.language === undefined ? {} : { analyzerName: ANALYZERS[field.language] }),
      // Set on every text field, also to none, so a removed map is no longer named.
      ...(isText ? { synonymMapNames: [...synonyms] } : {}),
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

  /**
   * The search text in Lucene syntax: every word required, the last one also as a prefix, every
   * word also as a fuzzy term when typos are on. Prefix and fuzzy terms skip the analyzer (no
   * stems, no synonyms), so with a language or synonyms the last word is also given whole.
   */
  private _textOf(words: readonly string[], shape: SearchIndexShape): string {
    if (words.length === 0) {
      return '*';
    }
    const isAnalyzed =
      shape.synonyms.length > 0 ||
      Object.values(shape.fields).some((f) => f.language !== undefined);
    // The words are runs of letters and digits, so nothing in them needs escaping.
    return words
      .map((w, i) => {
        const isLast = i === words.length - 1;
        const edits = shape.typos === true ? this._editsOf(w) : 0;
        const terms = [
          ...(isLast && !isAnalyzed ? [] : [w]),
          ...(isLast ? [`${w}*`] : []),
          ...(edits === 0 ? [] : [`${w}~${String(edits)}`]),
        ];
        // searchMode 'all' joins the terms of a group with AND unless told otherwise.
        return terms.length === 1 ? `+${w}${isLast ? '*' : ''}` : `+(${terms.join(' OR ')})`;
      })
      .join(' ');
  }

  /** How many letters a word of a query may be off with typos on: none, 1 or 2 by its length. */
  private _editsOf(word: string): number {
    if (word.length >= TWO_TYPOS) {
      return 2;
    }
    return word.length >= ONE_TYPO ? 1 : 0;
  }

  /** The options of a search: the mode, the fields, the filter, the sort and the page. */
  private _optionsOf(
    query: SearchQuery,
    searchFields: readonly string[] | undefined,
  ): AzureSearchOptions<AzureRecord> {
    const abortSignal = this.callSignal;
    return {
      // A search that ran out of its time closes its request.
      ...(abortSignal === undefined ? {} : { abortSignal }),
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
