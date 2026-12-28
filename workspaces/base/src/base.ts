import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';
import {
  BaseError,
  config,
  type ConnectionDirection,
  connections,
  DeveloperError,
  logger,
  sourceHookTool,
  sourceSettings,
  type HookSet,
  type SourceSettings,
} from '@leyyo/core';
import { SearchAuthenticationError } from './search-authentication.error.ts';
import { SearchEngineError } from './search-engine.error.ts';
import { SearchPatternLengthError } from './search-pattern-length.error.ts';
import { SearchQueryError } from './search-query.error.ts';
import { SearchQuotaError } from './search-quota.error.ts';
import { SearchRegexRefusedError } from './search-regex-refused.error.ts';
import { SearchRequestError } from './search-request.error.ts';
import { SearchTimeoutError } from './search-timeout.error.ts';
import { SearchUnavailableError } from './search-unavailable.error.ts';
import { searchHooks, type SearchHook } from './hooks.ts';
import { SearchConfig } from './config/search.config.ts';
import { searchMetrics } from './metrics.ts';
import { searchHighlighter } from './highlighter.ts';
import { searchMatcher } from './matcher.ts';
import type { SearchConnectionScope } from './search-connection-scope.ts';
import { SearchDirectionItems, type SearchDirection } from './search-direction.ts';
import { SearchFieldTypeItems, type SearchFieldType } from './search-field-type.ts';
import { SearchFilterOpItems, type SearchFilterOp } from './search-filter-op.ts';
import { SearchLanguageItems, type SearchLanguage } from './search-language.ts';
import { FQN } from './leyyo/namespace.ts';

/** One of the error classes of the package; a driver maps the errors of its library to them. */
export type SearchErrorClass =
  | typeof SearchUnavailableError
  | typeof SearchAuthenticationError
  | typeof SearchTimeoutError
  | typeof SearchQuotaError
  | typeof SearchQueryError
  | typeof SearchEngineError;

/** A single value of a field. */
export type SearchScalar = string | number | boolean;

/** The value of a field: a single value, or an array of texts or numbers. */
export type SearchValue = SearchScalar | readonly string[] | readonly number[];

/** A nested object of a document: its fields, which may nest again. */
export interface SearchObject {
  /** The fields. */
  readonly [field: string]: SearchValue | SearchObject | null | undefined;
}

/**
 * A document of an index: its id and its fields. A field of the value `null` or `undefined` is
 * left out. A field may hold an object (`address: { city: 'Izmir' }`, 4 levels at most, never an
 * array of objects); its fields are declared and named with dots (`address.city`). Fields the
 * index does not declare are kept and given back, never searched, filtered or sorted. Drivers
 * receive documents flat, a nested name joined with `__` (`address__city`).
 */
export interface SearchDocument {
  /** The id, unique in the index: 1 to 200 letters, digits, `-` or `_`. */
  readonly id: string;
  /** The fields. */
  readonly [field: string]: SearchValue | SearchObject | null | undefined;
}

/** A field of an index: its type, and whether it holds an array. */
export interface SearchFieldSpec {
  /** The type of the field (of its items, for an array). */
  readonly type: SearchFieldType;
  /** Whether the field holds an array; only `text`, `keyword` and `number` fields may. */
  readonly isArray?: boolean;
  /**
   * The language of a `text` field: its words are stemmed and its stop words skipped the way of
   * that language. The `language` of the index when not given.
   */
  readonly language?: SearchLanguage;
  /**
   * How much a match in this `text` field counts against the other text fields: 1 to 10, 1 by
   * default (`title: { type: 'text', weight: 3 }`).
   */
  readonly weight?: number;
}

/**
 * How an index is made: its fields, by name. `id` is always there and never declared. A field of
 * a nested object is named with dots: `'address.city': 'keyword'`.
 */
export interface SearchIndexSpec {
  /** The fields, as a type (`title: 'text'`) or a spec (`tags: { type: 'keyword', isArray: true }`). */
  readonly fields: Readonly<Record<string, SearchFieldType | SearchFieldSpec>>;
  /**
   * The language of every `text` field without one of its own; without it words are taken as
   * they are (no stems, no stop words).
   */
  readonly language?: SearchLanguage;
  /**
   * Groups of words that mean the same: a query with one of them finds the others too
   * (`[['sofa', 'couch'], ['tv', 'television']]`). Single words, 2 to 20 in a group, 100 groups at
   * most; compared in lower case.
   */
  readonly synonyms?: readonly (readonly string[])[];
  /**
   * Whether a word of a query also finds words a letter or two away (typos): `true` turns it on,
   * `false` off; the engine's own default when not given.
   */
  readonly typos?: boolean;
}

/** A field as drivers receive it. */
export interface SearchField {
  /** The type of the field (of its items, for an array). */
  readonly type: SearchFieldType;
  /** Whether the field holds an array. */
  readonly isArray: boolean;
  /** The language of a `text` field, its own or the index's; none when not given. */
  readonly language?: SearchLanguage;
  /** The weight of a `text` field, 1 to 10; 1 for the other types. */
  readonly weight: number;
}

/**
 * An index spec as drivers receive it: every field as a spec, `id` not among them, a nested name
 * joined with `__` (`address__city`).
 */
export interface SearchIndexShape {
  /** The declared fields, by name. */
  readonly fields: Readonly<Record<string, SearchField>>;
  /** The groups of words that mean the same, in lower case; none when empty. */
  readonly synonyms: readonly (readonly string[])[];
  /** Whether words a letter or two away match; the engine's default when not given. */
  readonly typos?: boolean;
}

/**
 * One condition of a search: `{ name: 'lang', op: 'in', values: ['en', 'tr'] }`. The name is a
 * declared field other than a `text` one, or `id`; a `date` field takes ISO 8601 times. A
 * document without the field matches the negations in some engines and not in others.
 * @see ISO 8601
 */
export interface SearchCondition {
  /** The field. */
  readonly name: string;
  /** The operator; it must fit the type of the field. */
  readonly op: SearchFilterOp;
  /** The values: one for `eq` to `lte`, two for `between`, one or more for the others. */
  readonly values: readonly SearchScalar[];
}

/** One key of a sort. */
export interface SearchOrder {
  /** A declared `keyword`, `number` or `date` field that is not an array, or `id`. */
  readonly name: string;
  /** The direction. */
  readonly direction: SearchDirection;
}

/** What `search` looks for, in the shape of the leyyo list filters (`pag`). */
export interface SearchRequest {
  /** The free text, searched in the `text` fields; every document when empty. */
  readonly query?: string;
  /** The conditions and groups of them, joined with AND. */
  readonly where?: readonly SearchWhere[];
  /**
   * The sort. Without one, a search with a query gives the best matches first, one without a
   * query sorts by `id`.
   */
  readonly orderBy?: readonly SearchOrder[];
  /**
   * How many documents at most; 1 to 250, 20 when not given. A value outside is corrected to the
   * nearest allowed one (`limit` of the result).
   */
  readonly limit?: number;
  /**
   * How many documents to skip, from 0; `offset + limit` is at most 1000. A value outside is
   * corrected to the nearest allowed one (`offset` of the result).
   */
  readonly offset?: number;
  /**
   * The fields to count the values of over every match (`keyword` and `boolean` fields, arrays
   * too; at most 10), given back as `facets` of the result.
   */
  readonly facets?: readonly string[];
  /**
   * Marks the words of the query in the text fields of the documents of the page (`highlights` of
   * the result): `{}` for the defaults, `{ pre: '<b>', post: '</b>', snippetWords: 20 }`.
   */
  readonly highlight?: SearchHighlight;
}

/** Options of `upsert` and `delete`. */
export interface SearchWriteOptions {
  /**
   * Whether the call returns only once its writes are visible to searches; `true` by default.
   * `false` lets a bulk load skip that wait: Elasticsearch and OpenSearch write without a refresh,
   * Meilisearch and Algolia do not wait for their task, Solr commits within a second; the writes
   * show after the engine's own refresh. The engines that show writes at once do the same either
   * way.
   */
  readonly isWaiting?: boolean;
  /**
   * How many documents (or ids) one request carries; a larger call is split into requests of this
   * size, sent one after another. 500 by default, 1 to 10 000.
   */
  readonly batchSize?: number;
}

/** A write as drivers receive it. */
export interface SearchWrite {
  /** Whether the driver waits until the write is visible to searches. */
  readonly isWaiting: boolean;
}

/** What `search` found. */
export interface SearchResult {
  /** The documents of the page, in order. */
  readonly items: SearchDocument[];
  /** The limit the search used: the one asked, corrected into 1 to 250. */
  readonly limit: number;
  /** The offset the search used: the one asked, corrected so that `offset + limit` is at most 1000. */
  readonly offset: number;
  /**
   * The number of every document that matches. Engines may estimate it for large results
   * (Meilisearch) or stop counting at a limit.
   */
  readonly total: number;
  /**
   * The counts of the facets the search asked for, over every match: per field, per value (a
   * boolean as `true` / `false`), the 100 most frequent values. Only when `facets` was given.
   */
  readonly facets?: SearchFacets;
  /**
   * The text fields of the documents of the page with the words of the query marked, per id and
   * field (only the fields where a word matched). Only when `highlight` was given with a query.
   */
  readonly highlights?: SearchHighlights;
}

/** How the words a query matched are marked in the text fields of the documents of a page. */
export interface SearchHighlight {
  /** Put before a matched word; `<em>` by default. */
  readonly pre?: string;
  /** Put after a matched word; `</em>` by default. */
  readonly post?: string;
  /**
   * The words around the first match a field is cut to (a snippet, `…` where it is cut); the
   * whole field without it.
   */
  readonly snippetWords?: number;
  /** Whether the text is HTML-escaped before it is marked; `true` by default. */
  readonly isHtmlEscaped?: boolean;
}

/** The marked text fields of the documents of a page: per id, per field. */
export type SearchHighlights = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** The counts of facets: per field, per value. */
export type SearchFacets = Readonly<Record<string, Readonly<Record<string, number>>>>;

/** How many values of a facet are counted. */
export const SEARCH_FACET_VALUES = 100;

/**
 * The longest `matches` value, in characters; a longer one is refused with
 * `SearchPatternLengthError`.
 */
export const SEARCH_PATTERN_MAX_LENGTH = 100;

/**
 * Conditions joined in a group: `{ or: [a, b] }` (at least one), `{ and: [a, b] }` (every one);
 * a group holds conditions and groups, as deep as needed.
 */
export type SearchGroup =
  { readonly or: readonly SearchWhere[] } | { readonly and: readonly SearchWhere[] };

/** One item of `where`: a condition, or a group of them. */
export type SearchWhere = SearchCondition | SearchGroup;

/** A group as drivers receive it. */
export interface SearchClauseGroup {
  /** How its items are joined. */
  readonly join: 'and' | 'or';
  /** Its clauses and groups; never empty. */
  readonly items: readonly SearchFilter[];
}

/** One item of the filter of a search as drivers receive it: a clause, or a group of them. */
export type SearchFilter = SearchClause | SearchClauseGroup;

/** How a driver writes a filter: a clause, and the joins of its parts. */
export interface SearchFold<T> {
  readonly leaf: (clause: SearchClause) => T;
  readonly and: (parts: T[]) => T;
  readonly or: (parts: T[]) => T;
}

/** A condition as drivers receive it: the type of its field, dates as epoch milliseconds. */
export interface SearchClause {
  /** The field, or `id`. */
  readonly name: string;
  /** The operator. */
  readonly op: SearchFilterOp;
  /** The values, dates as epoch milliseconds. */
  readonly values: readonly SearchScalar[];
  /** The type of the field; `keyword` for `id`. */
  readonly type: SearchFieldType;
  /** Whether the field holds an array. */
  readonly isArray: boolean;
}

/** A search as drivers receive it: the defaults filled in, dates as epoch milliseconds. */
export interface SearchQuery {
  /** The free text, trimmed; `''` for none. */
  readonly query: string;
  /** The clauses and groups of them, joined with AND; empty for none. */
  readonly where: readonly SearchFilter[];
  /**
   * The sort; `id` is its last key. Empty only for a search with a query and no sort given: the
   * engine's relevance.
   */
  readonly orderBy: readonly SearchOrder[];
  /** How many documents at most. */
  readonly limit: number;
  /** How many documents to skip. */
  readonly offset: number;
  /** The fields to count the values of; empty for none. */
  readonly facets: readonly string[];
  /** The index. */
  readonly shape: SearchIndexShape;
}

/** What a driver found: the page and the total, dates as epoch milliseconds. */
export interface SearchPage {
  /** The documents of the page, in order. */
  readonly items: SearchDocument[];
  /** The number of every document that matches. */
  readonly total: number;
  /** The counts of the facets of the query; the base keeps the most frequent values. */
  readonly facets?: SearchFacets;
}

/** The options every search driver's options extend. */
export interface SearchOptions {
  /**
   * How long a call may take; it fails with `SearchTimeoutError` after that (opening the connection
   * with `SearchUnavailableError`). The drivers abort the request at that moment and give the engine
   * the time left where it has a server-side limit (MongoDB `maxTimeMS`, the Couchbase Search
   * timeout), so the engine stops the work; an engine without either may still finish it. 5
   * minutes by default (`dsr.10.3`); `0` turns the limit off; an integer from 0 to 2 147 483 647,
   * else the connection does not open (`leyyo.search.invalid-timeout`).
   */
  readonly timeoutMs?: number | undefined;
  /**
   * Whether the connection opens at start. Off by default (on for the memory engine): a search
   * engine only takes calls from the application, so it opens on its first call (a search, a
   * write, a ping), where the driver loads its library and makes its client, and a wrong secret
   * shows there. Its config is still read and checked at start. `SEARCH_EAGER` wins over it.
   */
  readonly eager?: boolean | undefined;
  /**
   * How long the client of the connection lives: `process` (default), one client for the process;
   * `request`, one client per request, only on a driver that runs per request
   * (`connectionScopes`), else a developer error (`leyyo.search.unsupported-scope`). Given in code
   * only: no driver config reads it, as it follows the runtime, not the deployment.
   * It never opens at start: with `eager: true` or `SEARCH_EAGER=true` the request scope is a
   * developer error (`leyyo.search.eager-request`).
   */
  readonly connectionScope?: SearchConnectionScope | undefined;
}

/** A connection of another repo's driver that a search driver builds on (`dsr.5`). */
export interface SearchRoot {
  /** The name of the connection in its own pool. */
  readonly name: string;
  /** Its options, resolved after the config is loaded, and its `.native(...)`. */
  readonly $leyyo: { options(): object; readonly library: unknown };
}

/** The name of a search engine connection created without one. */
export const SEARCH_DEFAULT_NAME = 'main';

/**
 * Where a connection takes its settings from, given by its setup: the options themselves, or the
 * config section to read them from at bootstrap (`SourceSettings` of `@leyyo/core`).
 */
export type SearchSettings<O extends object, C extends object> = SourceSettings<O, C>;

/**
 * What only the packages of leyyo use of a connection (`nam.1.6`).
 * @internal
 */
export interface SearchBaseLeyyo<O> {
  /** The options of the connection, read from its config on the first call (after the load). */
  options(): O;
  /** What `.native(...)` gave the driver; `undefined` without it. */
  readonly library: unknown;
  /**
   * Whether the connection opens at start: `SEARCH_EAGER`, else its own `eager`, else the
   * driver's `defaultEager`. Reads its options (after the config load).
   */
  isEager(): boolean;
}

const log = logger.named(FQN.of('SearchBase'));

/**
 * The values of options as plain data, to compare them: no class, no `undefined` field and no
 * empty object, so options given in code and a config with the same values are equal.
 */
const plain = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(plain);
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    const inner = plain(field);
    const isEmpty = typeof inner === 'object' && inner !== null && Object.keys(inner).length === 0;
    if (inner !== undefined && !isEmpty) {
      out[key] = inner;
    }
  }
  return out;
};

/** The documents of one write request when the options give no size. */
const DEFAULT_BATCH = 500;
/** The limit of a call without `timeoutMs`: a ceiling that only stops a call that never ends. */
const DEFAULT_TIMEOUT_MS = 300_000;
/** The longest Node.js timer: a longer one fires at once. */
const MAX_TIMEOUT_MS = 2_147_483_647;
/** The scopes of a driver that opens one client for the process. */
const PROCESS_SCOPE: readonly SearchConnectionScope[] = Object.freeze(['process']);

/** The running call of a driver: its signal and its deadline. */
interface CallScope {
  /** Aborted when the call ran out of its time. */
  readonly signal: AbortSignal;
  /** When the call runs out of its time, epoch milliseconds; `undefined` without a limit. */
  readonly deadline: number | undefined;
}

/** The call a driver method runs in, so it can pass its signal and its time left on. */
const callScope = new AsyncLocalStorage<CallScope>();
/** The largest write request. */
const MAX_BATCH = 10_000;
const NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const INDEX = /^[a-z][a-z0-9_]{2,62}$/;
/** The start of the names of a driver on a shared database (`prefixedName`), empty or snake_case. */
const PREFIX = /^([a-z][a-z0-9_]{0,29})?$/;
/** The prefix of `prefixedName` when the engine has none. */
const DEFAULT_PREFIX = 'search_';
const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const ID = /^[A-Za-z0-9_-]{1,200}$/;
/** A letter or a digit of any script: a query without one has no word to match. */
const WORDY = /[\p{L}\p{N}]/u;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 250;
const MAX_WINDOW = 1000;

/** The operators of a single value, by the type of the field. */
const SINGLE_OPS: Readonly<Record<SearchFieldType, readonly SearchFilterOp[]>> = {
  text: ['null', 'not-null'],
  keyword: ['eq', 'not-eq', 'in', 'not-in', 'starts', 'contains', 'matches', 'null', 'not-null'],
  number: ['eq', 'not-eq', 'gt', 'gte', 'lt', 'lte', 'between', 'in', 'not-in', 'null', 'not-null'],
  date: ['eq', 'not-eq', 'gt', 'gte', 'lt', 'lte', 'between', 'in', 'not-in', 'null', 'not-null'],
  boolean: ['eq', 'not-eq', 'null', 'not-null'],
};
const ARRAY_OPS: readonly SearchFilterOp[] = [
  'includes',
  'intersects',
  'not-intersects',
  'null',
  'not-null',
];
const ONE_VALUE: readonly SearchFilterOp[] = [
  'eq',
  'not-eq',
  'gt',
  'gte',
  'lt',
  'lte',
  'starts',
  'contains',
  'matches',
];
const NO_VALUE: readonly SearchFilterOp[] = ['null', 'not-null'];
/** How deep groups of conditions go. */
const MAX_DEPTH = 5;
/** How many fields a search counts facets of. */
const MAX_FACETS = 10;
const MAX_WEIGHT = 10;
const MAX_SYNONYM_GROUPS = 100;
const MAX_SYNONYMS = 20;
const SYNONYM = /^[\p{L}\p{N}]+$/u;
/** How deep fields nest: `a.b.c.d`. */
const MAX_NESTING = 4;
/** Joins the parts of a nested name as drivers see it. */
const JOIN = '__';
const ARRAY_TYPES: readonly SearchFieldType[] = ['text', 'keyword', 'number'];
const SORT_TYPES: readonly SearchFieldType[] = ['keyword', 'number', 'date'];
const ID_FIELD: SearchField = { type: 'keyword', isArray: false, weight: 1 };

/** The error classes of the package; an error of them is never mapped again. */
const OWN_ERRORS: readonly SearchErrorClass[] = [
  SearchUnavailableError,
  SearchAuthenticationError,
  SearchTimeoutError,
  SearchQuotaError,
  SearchQueryError,
  SearchEngineError,
];

/**
 * A named connection to a search engine. Drivers extend it; it opens on its first call (at
 * bootstrap when it is eager) and the lifecycle closes it at shutdown. An index is used once it is declared in the process, with
 * `ensureIndex` (which also makes it in the engine) or `define` (which only declares it): the
 * base checks every document, condition and sort against its fields before the driver sees them,
 * and keeps dates as epoch milliseconds in the engine and as ISO 8601 times outside.
 * @see ISO 8601
 */
export abstract class SearchBase<
  N = unknown,
  O extends SearchOptions = SearchOptions,
  C extends object = O,
> {
  /**
   * The setup of the connection `main`, configured: `{Driver}.configure({ ... })`. The steps after
   * it (`.native(...)`, `.hook(...)`) chain; `.attach()` is optional: it builds the connection there
   * and returns it, else the connection is built when the application starts.
   */
  static configure<S extends { configure(value: never): S }>(
    this: { create(name?: string): S },
    value: Parameters<S['configure']>[0],
  ): S {
    return this.create().configure(value);
  }

  /** The setup of a connection with a name, configured next: `{Driver}.named('reports').configure({ ... })`. */
  static named<S extends { configure(value: never): S }>(
    this: { create(name?: string): S },
    name: string,
  ): Pick<S, 'configure'> {
    const setup = this.create(name);
    return { configure: (value) => setup.configure(value) };
  }

  /**
   * What the driver does with its server: `outbound` for a search engine (it only takes the
   * application's calls; nothing inbound is mounted on it). Read by `SearchHost` to decide when
   * the connection opens (`connections.start` of `@leyyo/core`).
   */
  static direction: ConnectionDirection = 'outbound';

  /**
   * Whether a connection of the driver opens at start when neither its own `eager` (option or
   * key) nor `SEARCH_EAGER` says: off, so it opens on its first call. The memory engine says
   * `true`: it loads no library and opens nothing real, so its `native` reads right after the
   * start; `eager: false` still makes it open on its first call.
   */
  static defaultEager = false;

  /** The name of the connection, unique among the search engines of the process. */
  readonly name: string;
  /** The driver, e.g. `meili`. */
  readonly tech: string;
  private _native: N | undefined;
  /** The preparation of the store of records, and the client it is for. */
  private _recordsReady: { readonly native: N; readonly ready: Promise<void> } | undefined;
  /** The records of an engine in the process. */
  private readonly _processRecords = new Map<string, string>();
  /** The open in flight, so a second `connect` shares it and `close` waits for it. */
  private _connecting: Promise<void> | undefined;
  private readonly _searchSettings: SearchSettings<O, C>;
  private readonly _searchLibrary: unknown;
  /** The connection's own hooks, from `.hook(...)` of its setup. */
  private readonly _searchHooks: HookSet<SearchHook> | undefined;
  private _searchResolved: O | undefined;
  private _searchLeyyo: SearchBaseLeyyo<O> | undefined;
  /** When the connection opened, epoch milliseconds, for the `closed` hook. */
  private _searchOpenedAt = 0;
  /** The connection of another driver it shares (`dsr.5.5`), recorded by `shareOf`. */
  private _searchShared: { readonly area: string; readonly name: string } | undefined;
  private readonly _shapes = new Map<string, SearchIndexShape>();

  /**
   * Takes the driver, the name, where the settings come from and what `.native(...)` gave,
   * and the hooks `.hook(...)` gave. Options given in code are checked here; a config when it is
   * read.
   * @throws {DeveloperError} `leyyo.search.invalid-name`, `leyyo.search.unsupported-scope`,
   * `leyyo.search.eager-request`.
   */
  protected constructor(
    tech: string,
    name: string | undefined,
    settings: SearchSettings<O, C>,
    library?: unknown,
    hooks?: HookSet<SearchHook>,
  ) {
    const given = name ?? SEARCH_DEFAULT_NAME;
    if (!NAME.test(given)) {
      throw new DeveloperError('leyyo.search.invalid-name', 'A search engine name is kebab-case', {
        name: given,
        hint: 'An engine name is a lookup key, a config prefix part (SEARCH_MEILI_<NAME>_*) and a metric label; kebab-case keeps it one form everywhere.',
        fix: `Give the setup a kebab-case name: ${this.constructor.name}.named('product-catalog').configure(...), or ${this.constructor.name}.configure(...) for main.`,
      });
    }
    this.tech = tech;
    this.name = given;
    this._searchSettings = settings;
    this._searchLibrary = library;
    this._searchHooks = hooks;
    if ('options' in settings) {
      this._checkScope(settings.options);
    }
  }

  /**
   * The view of the connection for the packages of leyyo.
   * @internal
   */
  get $leyyo(): SearchBaseLeyyo<O> {
    this._searchLeyyo ??= {
      options: () => this.resolved(),
      library: this._searchLibrary,
      isEager: () =>
        !this._isPerRequest(this._areaSettings()?.eager) &&
        (this._areaSettings()?.eager ??
          (this.resolved().eager ??
            (this.constructor as { defaultEager?: boolean }).defaultEager) === true),
    };
    return this._searchLeyyo;
  }

  /** What the driver does with its server: the `static direction` of its class. */
  get direction(): ConnectionDirection {
    return (this.constructor as { direction?: ConnectionDirection }).direction ?? 'outbound';
  }

  /**
   * The options, resolved once: those given in code, or the values of the config, read after the
   * config is loaded. Drivers read them when they open, never in their constructor.
   * @throws {ConfigLoadError}, {DeveloperError} `leyyo.core.config.wrong-config`,
   * `leyyo.search.unsupported-scope`,
   * `leyyo.search.eager-request`.
   */
  protected resolved(): O {
    if (this._searchResolved === undefined) {
      const read = sourceSettings.read(this._searchSettings, { area: 'search', name: this.name });
      const options = 'options' in read ? read.options : this.toOptions(read.config);
      this._assertTimeout(options.timeoutMs);
      if (!('options' in read)) {
        // Options in code were checked at attach; a driver may turn the config's values.
        this._checkScope(options);
      }
      this._searchResolved = options;
    }
    return this._searchResolved;
  }

  /**
   * The options of a config: the config itself by default, since the config class implements the
   * options interface (`C` = `O`). A driver whose config differs (`dsr.3.5`) turns it here.
   */
  protected toOptions(values: C): O {
    return values as unknown as O;
  }

  /**
   * The attached connection of the root driver a driver built on it shares (`dsr.5.5`): of the same
   * class as `own` (the connection the driver would open), with the same connection parameters
   * (its options, compared after the config is resolved) and the same `.native(...)`, both compared
   * deeply. `undefined` when none matches; the driver then opens `own`. The values never reach a
   * log or an error; the start logs once which connection is shared, by name. `area` is the root
   * driver's area (`sql`, `document`, `cache`); the shared connection is recorded for the `opened`
   * hook (`sharedWith`).
   * @throws {DeveloperError} `leyyo.search.ambiguous-share` when several match.
   */
  protected shareOf<R extends SearchRoot>(
    own: R,
    attached: readonly R[],
    area: string,
  ): R | undefined {
    const wanted = this._parametersOf(own);
    const matches = attached.filter(
      (r) =>
        r !== own &&
        r.constructor === own.constructor &&
        isDeepStrictEqual(r.$leyyo.library, own.$leyyo.library) &&
        isDeepStrictEqual(this._parametersOf(r), wanted),
    );
    if (matches.length > 1) {
      throw new DeveloperError(
        'leyyo.search.ambiguous-share',
        'Several connections have the parameters of this search engine',
        {
          connection: this.name,
          driver: this.tech,
          connections: matches.map((r) => r.name),
          hint: 'The engine shares the attached connection with the same parameters; with several of them it cannot tell which one to share.',
          fix: `Keep one connection with these parameters (the others are the same connection twice), or make the "${this.name}" engine's parameters differ from all but one, e.g. another database or bucket.`,
        },
      );
    }
    const shared = matches[0];
    this._searchShared = shared === undefined ? undefined : { area, name: shared.name };
    if (shared !== undefined) {
      log.info('a search engine shares a connection', {
        engine: this.name,
        driver: this.tech,
        connection: shared.name,
      });
    }
    return shared;
  }

  /**
   * The connection parameters of a root connection, as plain data (`dsr.5.5`): its options without
   * `eager`, which says when it opens, not where, and with `connectionScope` `process` taken as the
   * default it is, so a root that names it still matches one that leaves it out (sql-22).
   */
  private _parametersOf(root: SearchRoot): unknown {
    const parameters: Record<string, unknown> = { ...root.$leyyo.options() };
    delete parameters['eager'];
    if (parameters['connectionScope'] === 'process') {
      delete parameters['connectionScope'];
    }
    return plain(parameters);
  }

  /**
   * Refuses a `connectionScope` the driver does not run, and `eager: true` with the request scope.
   * @throws {DeveloperError} `leyyo.search.unsupported-scope`, `leyyo.search.eager-request`.
   */
  private _checkScope(options: O): void {
    const scope = this._scopeOf(options);
    if (this.connectionScopes.includes(scope)) {
      if (scope === 'request' && (options as { readonly eager?: boolean }).eager === true) {
        this._refuseEagerRequest('eager: true');
      }
      return;
    }
    const driver = this.constructor.name;
    throw new DeveloperError(
      'leyyo.search.unsupported-scope',
      `${driver} (${this.name}) does not run with the connection scope ${scope}`,
      {
        connection: this.name,
        driver: this.tech,
        scope,
        scopes: [...this.connectionScopes],
        hint: 'A client per request is for runtimes that forbid reusing a socket across requests (Cloudflare Workers); the drivers of Node.js open one client for the process.',
        fix: `Leave connectionScope out of the options of ${driver} (process), or use a driver that runs per request.`,
      },
    );
  }

  /** The `connectionScope` of the options; `process` without it. */
  private _scopeOf(options: O): SearchConnectionScope {
    return options.connectionScope ?? 'process';
  }

  /**
   * Whether the engine has the request scope, so nothing opens it at start: its client opens per
   * request.
   * @throws {DeveloperError} `leyyo.search.eager-request` when `SEARCH_EAGER` (`area`) turns it on.
   */
  private _isPerRequest(area: boolean | undefined): boolean {
    if (this._scopeOf(this.resolved()) !== 'request') {
      return false;
    }
    if (area === true) {
      this._refuseEagerRequest('SEARCH_EAGER=true');
    }
    return true;
  }

  /**
   * Refuses to open a engine with the request scope at start.
   * @throws {DeveloperError} `leyyo.search.eager-request`.
   */
  private _refuseEagerRequest(given: string): never {
    const driver = this.constructor.name;
    throw new DeveloperError(
      'leyyo.search.eager-request',
      `${driver} (${this.name}) opens a client per request and cannot open at start (${given})`,
      {
        connection: this.name,
        driver: this.tech,
        given,
        hint: 'With connectionScope request the client opens for each request and closes after it; at start there is no request, so the engine cannot be eager.',
        fix: `Leave eager out of the options of the "${this.name}" engine (or set it false) and unset SEARCH_EAGER and SEARCH_<DRIVER>_EAGER, or use connectionScope process.`,
      },
    );
  }

  /**
   * The client of the driver's library, for what Leyyo does not offer. With `connectionScope`
   * `process` it is one object for the process; with `request` it may be the client of the
   * current request only: read it where it is used, never keep it in a field or across requests
   * (Workers refuse a socket of another request).
   * @throws {DeveloperError} `leyyo.search.not-open` before `connect`.
   */
  get native(): N {
    if (this._native === undefined) {
      throw new DeveloperError(
        'leyyo.search.not-open',
        'The native client exists once the connection is open',
        {
          connection: this.name,
          driver: this.tech,
          hint: 'The client of the library is created when the engine opens: on its first call, or at bootstrap for an eager one; before that there is none.',
          fix: `Await connect() of the "${this.name}" engine before reading .native, read it after a call, or open the engine at start with .configure({ eager: true }) (SEARCH_<DRIVER>_EAGER=true, SEARCH_EAGER=true).`,
        },
      );
    }
    return this.clientOf(this._native);
  }

  /**
   * How long the client of the connection lives: `process` (default), one client opened once and
   * shared by every call until shutdown, so `native` is the same object for every call; `request`,
   * one client per request (an edge driver), so `native` belongs to the request that reads it and
   * is never kept beyond it. Read from the options, so after the config is loaded for a config
   * source.
   */
  get connectionScope(): SearchConnectionScope {
    return this._scopeOf(this.resolved());
  }

  /**
   * The connection scopes the driver runs: `process` only; a driver that opens a client per
   * request adds `request`. Asked while the connection is built, so a getter, never a field.
   */
  protected get connectionScopes(): readonly SearchConnectionScope[] {
    return PROCESS_SCOPE;
  }

  /** Whether the connection is open. */
  get isConnected(): boolean {
    return this._native !== undefined;
  }

  /**
   * Opens the connection: `SearchHost` calls it at bootstrap for an eager engine, else its first
   * call does, after the config is loaded. Does nothing when it is open; a call while an open is in flight waits for that one, so two clients
   * are never opened at once.
   * @throws {SearchUnavailableError} and the other error classes, mapped from the library's error.
   * @param signal aborts the open (the deadline of a shared first open,
   * `CONNECTIONS_OPEN_TIMEOUT_MS` of `@leyyo/core`): it fails at once, so the next call opens
   * again, and a client that opens anyway is closed.
   */
  async connect(signal?: AbortSignal): Promise<void> {
    if (this._native !== undefined) {
      return;
    }
    if (this._connecting !== undefined) {
      return this._connecting;
    }
    // A missing or wrong config is the config's error, never one of the engine.
    this.resolved();
    const connecting = this._open(signal);
    this._connecting = connecting;
    try {
      await connecting;
    } finally {
      if (this._connecting === connecting) {
        this._connecting = undefined;
      }
    }
  }

  /** Opens the client, then reports it to the hooks; `connect` keeps it in flight. */
  private async _open(signal: AbortSignal | undefined): Promise<void> {
    try {
      this._native = await this._openWithin(signal);
    } catch (e) {
      throw this.mapError(e, 'connect');
    }
    this._searchOpenedAt = Date.now();
    sourceHookTool.opened(searchHooks, {
      area: 'search',
      tech: this.tech,
      name: this.name,
      driver: this,
      settings: this._searchSettings,
      options: this.resolved(),
      library: this._searchLibrary,
      ...(this._searchShared === undefined ? {} : { sharedWith: this._searchShared }),
      own: this._searchHooks,
    });
  }

  /**
   * `open` within `timeoutMs` and until `signal` aborts (then it fails at once with
   * `SearchUnavailableError`); a client that opens later is closed when it arrives.
   */
  private async _openWithin(signal: AbortSignal | undefined): Promise<N> {
    const open = (): Promise<N> =>
      this._withTimeout(
        'connect',
        () => this.open(),
        (late) => this.shut(late),
      );
    if (signal === undefined) {
      return open();
    }
    const params = {
      connection: this.name,
      driver: this.tech,
      op: 'connect',
      reason: 'aborted',
    };
    if (signal.aborted) {
      throw new SearchUnavailableError(params);
    }
    const aborted = Promise.withResolvers<never>();
    const state = { isAborted: false };
    const onAbort = (): void => {
      state.isAborted = true;
      aborted.reject(new SearchUnavailableError(params));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const opening = open();
    try {
      return await Promise.race([opening, aborted.promise]);
    } catch (e) {
      if (state.isAborted) {
        // An open that fails late opened nothing; a client that fails to close is logged.
        void opening.then(
          (late) =>
            Promise.resolve()
              .then(() => this.shut(late))
              .catch((f: unknown) => {
                log.warn('a client that opened after its open was aborted failed to close', f, {
                  engine: this.name,
                  driver: this.tech,
                });
              }),
          () => undefined,
        );
      }
      throw e;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  /**
   * Closes the connection; the lifecycle calls it at shutdown. Does nothing when it is closed. An
   * open still in flight is waited for and its client closed, so none is left behind.
   * @throws {SearchEngineError} and the other error classes, mapped from the library's error.
   */
  async close(): Promise<void> {
    if (this._connecting !== undefined) {
      // Its failure belongs to the caller of `connect`; there is nothing to close then.
      await this._connecting.catch(() => undefined);
    }
    const native = this._native;
    if (native === undefined) {
      return;
    }
    this._native = undefined;
    try {
      await this.shut(native);
    } catch (e) {
      throw this.mapError(e, 'close');
    } finally {
      sourceHookTool.closed(searchHooks, {
        area: 'search',
        tech: this.tech,
        name: this.name,
        openedAt: this._searchOpenedAt,
        own: this._searchHooks,
      });
    }
  }

  /**
   * The health check of the engine: one cheap call that needs the engine to answer.
   * @throws {SearchUnavailableError} when the connection is not open, and the other error classes.
   */
  async ping(): Promise<void> {
    await this._call('ping', (n) => this.check(n));
  }

  /**
   * Whether the engine keeps records (`getRecord`, `setRecordIf`): a write it can make
   * conditionally (a version, a CAS, a compare in one script), or the process's own memory for an
   * engine in the process. Meilisearch, Typesense, Algolia, Azure AI Search and Manticore have none.
   */
  get hasRecords(): boolean {
    return (
      this.keepsRecordsInProcess ||
      (this.readRecord !== undefined && this.writeRecordIf !== undefined)
    );
  }

  /**
   * The value of a record: a small keyed text the driver keeps beside the indexes
   * (`leyyo_search_records`), for leases and locks across processes (`@leyyo/search-migrate`);
   * `undefined` when there is none.
   * @throws {DeveloperError} `leyyo.search.invalid-record-key`, `leyyo.search.no-compare-and-set`
   * for an engine without records (`hasRecords`).
   * @throws {SearchUnavailableError} when the engine is not open, and the other error classes,
   * mapped from the library's error.
   */
  async getRecord(key: string): Promise<string | undefined> {
    this._checkRecords(key);
    if (this.keepsRecordsInProcess) {
      return this._inProcess('get-record', () => this._processRecords.get(key));
    }
    return this._call('get-record', async (n) => {
      await this._prepareRecords(n);
      return this.readRecord?.(n, key);
    });
  }

  /**
   * Writes a record only while it holds `expected` (`undefined`: while it is missing), atomically:
   * two processes that read the same value never both write. `next` `undefined` removes it. A
   * write another process made at the same time is `false`, as a value that differs is.
   * @returns Whether it was written.
   * @throws {DeveloperError} `leyyo.search.invalid-record-key`, `leyyo.search.no-compare-and-set`.
   * @throws {SearchUnavailableError} when the engine is not open, and the other error classes,
   * mapped from the library's error.
   */
  async setRecordIf(
    key: string,
    expected: string | undefined,
    next: string | undefined,
  ): Promise<boolean> {
    this._checkRecords(key);
    if (this.keepsRecordsInProcess) {
      return this._inProcess('set-record', () => {
        if (this._processRecords.get(key) !== expected) {
          return false;
        }
        if (next === undefined) {
          this._processRecords.delete(key);
        } else {
          this._processRecords.set(key, next);
        }
        return true;
      });
    }
    return this._call('set-record', async (n) => {
      await this._prepareRecords(n);
      return (await this.writeRecordIf?.(n, key, expected, next)) === true;
    });
  }

  /**
   * Runs a record operation of an engine in the process as a call on the engine: a down optional
   * engine fails at once, an engine left for its first call opens here, and the operation is
   * measured (`searchMetrics`). So the lease and the history of a migration or a seed run are its
   * first use of the engine, as on an engine that keeps its records in the server. An engine not
   * known to `connections` (no host) keeps its records closed too.
   * @throws {BaseError} what its open throws; `SearchUnavailableError` for a down engine.
   */
  private async _inProcess<T>(op: string, work: () => T): Promise<T> {
    const connection = connections.find('search', this.name);
    connection?.assertUp();
    if (connection !== undefined && this._native === undefined) {
      await connection.ensureOpen();
    }
    const startedAt = performance.now();
    const value = work();
    searchMetrics.measured(this.name, op, 'ok', (performance.now() - startedAt) / 1000);
    connection?.report();
    return value;
  }

  /**
   * Creates the store of the records once per client; calls at the same time share the one
   * preparation, and a failed one is tried again by the next call.
   */
  private async _prepareRecords(native: N): Promise<void> {
    if (this._recordsReady?.native !== native) {
      const ready = Promise.resolve(this.prepareRecords?.(native));
      this._recordsReady = { native, ready };
      ready.catch(() => {
        if (this._recordsReady?.ready === ready) {
          this._recordsReady = undefined;
        }
      });
    }
    await this._recordsReady.ready;
  }

  /**
   * A record key: letters, digits and `:._-`, at most 200 characters; an engine with records.
   * @throws {DeveloperError} `leyyo.search.invalid-record-key`, `leyyo.search.no-compare-and-set`.
   */
  private _checkRecords(key: string): void {
    if (!this.hasRecords) {
      throw new DeveloperError(
        'leyyo.search.no-compare-and-set',
        `${this.tech} (${this.name}) cannot write a record atomically`,
        {
          connection: this.name,
          driver: this.tech,
          hint: `${this.tech} has no conditional write (a version or a compare-and-set of a document), so two processes could both take the same lease.`,
          fix: 'Run what needs the lease from one process: `leyyo run search.migrate` in a deploy job, not at the start of every pod.\nCheck .hasRecords in code that runs on several engines.',
        },
      );
    }
    if (!/^[A-Za-z0-9:._-]{1,200}$/.test(key)) {
      throw new DeveloperError('leyyo.search.invalid-record-key', `Invalid record key: ${key}`, {
        connection: this.name,
        driver: this.tech,
        key,
        hint: 'A record key is a document id in every engine, kept plain so it reads the same in each: letters, digits and :._- only.',
        fix: "Give a key such as 'lease:migrate' or 'history'.",
      });
    }
  }

  /**
   * Declares an index in the process without calling the engine, for a process that uses an index
   * another one makes. A second call replaces the fields.
   * @throws {DeveloperError} `leyyo.search.invalid-index`, `leyyo.search.invalid-spec`.
   */
  define(index: string, spec: SearchIndexSpec): void {
    this._assertIndex(index);
    this._shapes.set(index, this._shapeOf(index, spec));
  }

  /**
   * Declares an index and makes it in the engine; when it exists, its fields are brought to the
   * spec as far as the engine can (new fields are added; a field of another type fails in most
   * engines).
   * @throws {DeveloperError} `leyyo.search.invalid-index`, `leyyo.search.invalid-spec`.
   * @throws {SearchQueryError} when the engine cannot change the index to the spec.
   */
  async ensureIndex(index: string, spec: SearchIndexSpec): Promise<void> {
    this.define(index, spec);
    const shape = this._knownShape(index);
    await this._call('ensure-index', async (n) => {
      if (await this.existsIndex(n, index)) {
        await this.updateIndex(n, index, shape);
      } else {
        await this.makeIndex(n, index, shape);
      }
    });
  }

  /**
   * Whether the index exists in the engine.
   * @throws {DeveloperError} `leyyo.search.invalid-index`.
   */
  async hasIndex(index: string): Promise<boolean> {
    this._assertIndex(index);
    return this._call('has-index', (n) => this.existsIndex(n, index));
  }

  /**
   * Drops the index with its documents; does nothing when it does not exist. It stays declared.
   * @throws {DeveloperError} `leyyo.search.invalid-index`.
   */
  async dropIndex(index: string): Promise<void> {
    this._assertIndex(index);
    await this._call('drop-index', async (n) => {
      if ((await this.existsIndex(n, index)) || (await this.isUnfinished(n, index))) {
        await this.removeIndex(n, index);
      }
    });
  }

  /**
   * Writes documents: a new id is added, a known one replaced with all its fields. Nothing for no
   * documents. The write is visible to searches when the call returns.
   * @throws {DeveloperError} `leyyo.search.unknown-index`, `leyyo.search.invalid-document`.
   * @throws {SearchQueryError} when the index does not exist in the engine.
   */
  async upsert(
    index: string,
    documents: readonly SearchDocument[],
    options: SearchWriteOptions = {},
  ): Promise<void> {
    const shape = this._knownShape(index);
    const { write, batchSize } = this._writeOf(index, options);
    const ids = new Set<string>();
    const stored = documents.map((d) => {
      const document = this._storedOf(shape, d);
      if (ids.has(document.id)) {
        throw new DeveloperError('leyyo.search.invalid-document', 'A document id is given twice', {
          hint: 'One upsert writes each document once; two documents with the same id would leave it unclear which one is kept.',
          fix: 'Give each id once in the documents of one upsert(...) call; merge the duplicates first, or upsert them in separate calls.',
          connection: this.name,
          driver: this.tech,
          index,
          id: document.id,
        });
      }
      ids.add(document.id);
      return document;
    });
    for (let at = 0; at < stored.length; at += batchSize) {
      const batch = stored.slice(at, at + batchSize);
      await this._call('upsert', (n) => this.upsertDocuments(n, index, batch, shape, write));
    }
  }

  /**
   * The documents of the ids, in the order of the ids; an unknown id is left out.
   * @throws {DeveloperError} `leyyo.search.unknown-index`, `leyyo.search.invalid-id`.
   * @throws {SearchQueryError} when the index does not exist in the engine.
   */
  async get(index: string, ids: readonly string[]): Promise<SearchDocument[]> {
    const shape = this._knownShape(index);
    this._assertIds(index, ids);
    if (ids.length === 0) {
      return [];
    }
    const unique = [...new Set(ids)];
    const found = await this._call('get', (n) => this.fetchDocuments(n, index, unique, shape));
    const byId = new Map(found.map((d) => [d.id, d]));
    return unique.flatMap((i) => {
      const document = byId.get(i);
      return document === undefined ? [] : [this._givenOf(shape, document)];
    });
  }

  /**
   * Deletes the documents of the ids; an unknown id is skipped.
   * @throws {DeveloperError} `leyyo.search.unknown-index`, `leyyo.search.invalid-id`.
   * @throws {SearchQueryError} when the index does not exist in the engine.
   */
  async delete(
    index: string,
    ids: readonly string[],
    options: SearchWriteOptions = {},
  ): Promise<void> {
    this._knownShape(index);
    this._assertIds(index, ids);
    const { write, batchSize } = this._writeOf(index, options);
    const unique = [...new Set(ids)];
    for (let at = 0; at < unique.length; at += batchSize) {
      const batch = unique.slice(at, at + batchSize);
      await this._call('delete', (n) => this.deleteDocuments(n, index, batch, write));
    }
  }

  /**
   * The write of the options and the size of its requests.
   * @throws {DeveloperError} `leyyo.search.invalid-write` for a batch size out of range.
   */
  private _writeOf(
    index: string,
    options: SearchWriteOptions,
  ): { readonly write: SearchWrite; readonly batchSize: number } {
    const batchSize = options.batchSize ?? DEFAULT_BATCH;
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_BATCH) {
      throw new DeveloperError(
        'leyyo.search.invalid-write',
        `A batch size is a whole number from 1 to ${String(MAX_BATCH)}, not ${String(batchSize)}`,
        {
          connection: this.name,
          driver: this.tech,
          index,
          batchSize,
          hint: 'A large write is split into requests of this many documents; engines refuse requests that are too large.',
          fix: 'Give a batchSize from 1 to 10000, or leave it out for 500.',
        },
      );
    }
    return { write: { isWaiting: options.isWaiting ?? true }, batchSize };
  }

  /**
   * The number of documents of the index.
   * @throws {DeveloperError} `leyyo.search.unknown-index`.
   * @throws {SearchQueryError} when the index does not exist in the engine.
   */
  async count(index: string): Promise<number> {
    this._knownShape(index);
    return this._call('count', (n) => this.countDocuments(n, index));
  }

  /**
   * Searches the index: the free text in its `text` fields, the conditions, the sort and the page.
   * A query that holds no letter or digit (`"!!!"`) has no word to match, so it finds nothing,
   * without asking the engine; an empty query finds every document.
   * @throws {DeveloperError} `leyyo.search.unknown-index`, `leyyo.search.unsupported-filter`.
   * @throws {SearchRequestError} for a request that does not fit the index (a user's mistake).
   * @throws {SearchPatternLengthError} for a `matches` value over `SEARCH_PATTERN_MAX_LENGTH` characters.
   * @throws {SearchRegexRefusedError} for a `matches` value written as a regular expression.
   * @throws {SearchQueryError} when the index does not exist in the engine.
   */
  async search(index: string, request: SearchRequest = {}): Promise<SearchResult> {
    const shape = this._knownShape(index);
    const query = this._queryOf(index, shape, request);
    if (query.query !== '' && !WORDY.test(query.query)) {
      return {
        items: [],
        limit: query.limit,
        offset: query.offset,
        total: 0,
        ...(query.facets.length === 0 ? {} : { facets: this._trimmedFacets(query.facets, {}) }),
      };
    }
    const page = await this._call('search', (n) => this.searchDocuments(n, index, query));
    const flat = page.items.slice(0, query.limit);
    const highlight = request.highlight;
    return {
      items: flat.map((d) => this._givenOf(shape, d)),
      limit: query.limit,
      offset: query.offset,
      ...(highlight === undefined || query.query === ''
        ? {}
        : {
            highlights: this._namedHighlights(
              searchHighlighter.mark(flat, shape, query.query, highlight),
            ),
          }),
      total: page.total,
      ...(query.facets.length === 0
        ? {}
        : { facets: this._trimmedFacets(query.facets, page.facets) }),
    };
  }

  /** Highlights with the names of the fields as callers see them. */
  private _namedHighlights(highlights: SearchHighlights): SearchHighlights {
    return Object.fromEntries(
      Object.entries(highlights).map(([id, fields]) => [
        id,
        Object.fromEntries(Object.entries(fields).map(([k, v]) => [this._fieldNameOf(k), v])),
      ]),
    );
  }

  /**
   * The facets of a page: every asked field, its most frequent values first (ties by value), at
   * most `SEARCH_FACET_VALUES` of them, no value counted 0.
   */
  private _trimmedFacets(fields: readonly string[], found: SearchFacets | undefined): SearchFacets {
    return Object.fromEntries(
      fields.map((f) => [
        this._fieldNameOf(f),
        Object.fromEntries(
          Object.entries(found?.[f] ?? {})
            .filter(([, n]) => n > 0)
            .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0))
            .slice(0, SEARCH_FACET_VALUES),
        ),
      ]),
    );
  }

  /**
   * The filter operators this engine runs; a search with another is a `DeveloperError`
   * (`leyyo.search.unsupported-filter`). Every operator by default; a driver whose engine lacks
   * some names the others.
   */
  get filterOps(): readonly SearchFilterOp[] {
    return SearchFilterOpItems;
  }

  /** Whether this engine runs groups of conditions (`{ or }`, `{ and }`); `true` by default. */
  readonly hasFilterGroups: boolean = true;

  /**
   * Whether this engine counts facets (`facets` of a search); a driver that does says so, a search
   * with facets on another is a `DeveloperError` (`leyyo.search.unsupported-filter`).
   */
  readonly hasFacets: boolean = false;

  /**
   * Whether this engine counts the facets of array fields too (each value of an array); `true` by
   * default, where `hasFacets` is.
   */
  readonly hasArrayFacets: boolean = true;

  /**
   * The languages this engine stems and skips stop words in (`language` of an index spec or a
   * field); none by default. An index with another is a `DeveloperError`
   * (`leyyo.search.unsupported-setting`).
   */
  get languages(): readonly SearchLanguage[] {
    return [];
  }

  /**
   * Whether the text fields of one index may have different languages; `true` by default. An
   * engine with one language per index says `false`.
   */
  readonly hasFieldLanguages: boolean = true;

  /** Whether this engine weighs its text fields (`weight` of a field spec); `false` by default. */
  readonly hasFieldWeights: boolean = false;

  /** Whether this engine takes `synonyms` of an index spec; `false` by default. */
  readonly hasSynonyms: boolean = false;

  /** Whether this engine takes `typos` of an index spec; `false` by default. */
  readonly hasTypoSettings: boolean = false;

  /**
   * Warns that a text field keeps the analyzer it was made with, for an engine that cannot change
   * it: the words written before would no longer be found. `kept` is the engine's own name of the
   * analyzer or language.
   */
  protected warnKeptLanguage(
    index: string,
    field: string,
    language: SearchLanguage | undefined,
    kept: string | undefined,
  ): void {
    log.warn('the index keeps the language it was made with; drop it and make it again', {
      engine: this.name,
      driver: this.tech,
      index,
      field,
      language: language ?? 'none',
      kept: kept ?? 'none',
    });
  }

  /**
   * Writes one item of a filter with the driver's own clause and joins, its groups folded down to
   * their clauses.
   */
  protected foldFilter<T>(filter: SearchFilter, fold: SearchFold<T>): T {
    if ('join' in filter) {
      const parts = filter.items.map((i) => this.foldFilter(i, fold));
      return filter.join === 'and' ? fold.and(parts) : fold.or(parts);
    }
    return fold.leaf(filter);
  }

  /**
   * The error of the package for an error of `op`: an error of the package stays as it is, an error
   * of the library becomes the class of `errorClassOf` (`SearchEngineError` without one), any other
   * error of the org stays as it is.
   */
  mapError(e: unknown, op = 'search'): BaseError {
    if (OWN_ERRORS.some((c) => e instanceof c)) {
      return e as BaseError;
    }
    const cls = this.errorClassOf(e);
    if (cls !== undefined) {
      return cls.from(e, { connection: this.name, driver: this.tech, op });
    }
    return e instanceof BaseError
      ? e
      : SearchEngineError.from(e, { connection: this.name, driver: this.tech, op });
  }

  /**
   * The client a call runs on, given the one `open` gave: itself by default. A driver whose client
   * can be replaced underneath it (a shared connection of another repo) gives the current one.
   */
  protected clientOf(native: N): N {
    return native;
  }

  /**
   * Creates the client of the library and checks that the engine answers. A driver loads its
   * library here (`await import(...)`, types with `import type`), so an application whose engine
   * never opens never loads it.
   */
  protected abstract open(): Promise<N>;
  /** Closes the client of the library. */
  protected abstract shut(native: N): Promise<void>;
  /** One cheap call that needs the engine to answer. */
  protected abstract check(native: N): Promise<void>;
  /** Whether the index exists. */
  protected abstract existsIndex(native: N, index: string): Promise<boolean>;
  /**
   * Whether the driver left a part of an index that does not exist (yet), e.g. its collection
   * without the search index, after a process that died in between: `dropIndex` drops it.
   */
  protected isUnfinished(native: N, index: string): Promise<boolean>;
  protected isUnfinished(): Promise<boolean> {
    return Promise.resolve(false);
  }
  /** Makes an index that does not exist. */
  protected abstract makeIndex(native: N, index: string, shape: SearchIndexShape): Promise<void>;
  /** Brings the fields of an existing index to the shape, as far as the engine can. */
  protected abstract updateIndex(native: N, index: string, shape: SearchIndexShape): Promise<void>;
  /** Drops an index that exists. */
  protected abstract removeIndex(native: N, index: string): Promise<void>;
  /**
   * Writes documents, visible to searches when it returns; never called with none, never with an
   * id twice. Dates are epoch milliseconds, fields without a value left out.
   */
  protected abstract upsertDocuments(
    native: N,
    index: string,
    documents: readonly SearchDocument[],
    shape: SearchIndexShape,
    write: SearchWrite,
  ): Promise<void>;
  /** The documents of the ids that exist, in any order; never called with none. */
  protected abstract fetchDocuments(
    native: N,
    index: string,
    ids: readonly string[],
    shape: SearchIndexShape,
  ): Promise<SearchDocument[]>;
  /** Deletes the documents of the ids; never called with none, never with an id twice. */
  protected abstract deleteDocuments(
    native: N,
    index: string,
    ids: readonly string[],
    write: SearchWrite,
  ): Promise<void>;
  /** The number of documents of the index. */
  protected abstract countDocuments(native: N, index: string): Promise<number>;
  /** The page of a search, in the order of the query, and the total. */
  protected abstract searchDocuments(
    native: N,
    index: string,
    query: SearchQuery,
  ): Promise<SearchPage>;
  /** The error class of a library error; `undefined` for `SearchEngineError`. */
  protected abstract errorClassOf(e: unknown): SearchErrorClass | undefined;

  /**
   * Whether the records live in the connection's own memory: an engine in the process (memory,
   * FlexSearch, Fuse.js, MiniSearch, Orama), which no other process shares.
   */
  protected readonly keepsRecordsInProcess: boolean = false;
  /**
   * Creates the store of the records when it is missing (an index, a collection, a table
   * `leyyo_search_records`); once per client, before the first record is read or written. Optional.
   */
  protected prepareRecords?(native: N): Promise<void>;
  /**
   * The value of a record, `undefined` when there is none. A driver without it (and without
   * `writeRecordIf`) has no records: `hasRecords` is false.
   */
  protected readRecord?(native: N, key: string): Promise<string | undefined>;
  /**
   * Writes a record only while it holds `expected` (`undefined`: missing), atomically; `next`
   * `undefined` removes it. A write that lost to another (a version conflict) answers `false`.
   */
  protected writeRecordIf?(
    native: N,
    key: string,
    expected: string | undefined,
    next: string | undefined,
  ): Promise<boolean>;

  /**
   * The error class of an HTTP status of the engine, for the drivers that talk HTTP: 401 and 403
   * `SearchAuthenticationError`, 408 and 504 `SearchTimeoutError`, 429 `SearchQuotaError`, any other
   * 4xx `SearchQueryError`, 502 and 503 `SearchUnavailableError` (a gateway without an engine
   * behind it, or an engine that is not serving), any other 5xx `SearchEngineError` (the engine
   * answered: a failure of the call, which never marks the connection down); `undefined` below 400.
   */
  protected classOfStatus(status: number): SearchErrorClass | undefined {
    if (status === 401 || status === 403) {
      return SearchAuthenticationError;
    }
    if (status === 408 || status === 504) {
      return SearchTimeoutError;
    }
    if (status === 429) {
      return SearchQuotaError;
    }
    if (status >= 400 && status < 500) {
      return SearchQueryError;
    }
    if (status === 502 || status === 503) {
      return SearchUnavailableError;
    }
    return status >= 500 ? SearchEngineError : undefined;
  }

  /**
   * The signal of the call a driver method runs in: aborted when the call ran out of its time
   * (`timeoutMs`), so the driver passes it to its library and the request ends with the call;
   * `undefined` outside a call or without a limit.
   */
  protected get callSignal(): AbortSignal | undefined {
    const scope = callScope.getStore();
    return scope?.deadline === undefined ? undefined : scope.signal;
  }

  /**
   * The milliseconds left of the call a driver method runs in (at least 1), for the server-side
   * limit of a statement (`maxTimeMS`, a query timeout), so the engine stops the work the caller
   * gave up; `undefined` outside a call or without a limit.
   */
  protected get callTimeLeftMs(): number | undefined {
    const deadline = callScope.getStore()?.deadline;
    return deadline === undefined ? undefined : Math.max(1, deadline - Date.now());
  }

  /**
   * Runs a call of the driver on the open client, within the timeout: measures it
   * (`searchMetrics`) and maps its errors.
   * @throws {SearchUnavailableError} when the connection is not open.
   * @throws {SearchTimeoutError} when the call timed out.
   */
  private async _call<T>(op: string, call: (native: N) => Promise<T>): Promise<T> {
    // The state of an optional connection: down, its operations fail at once (not the ping, which
    // tells whether it is back).
    const connection = connections.find('search', this.name);
    if (op !== 'ping') {
      connection?.assertUp();
    }
    // An engine left for its first call opens here; concurrent first calls share one open.
    if (connection !== undefined && this._native === undefined) {
      await connection.ensureOpen();
    }
    const native = this._native;
    if (native === undefined) {
      throw new SearchUnavailableError({ connection: this.name, driver: this.tech, op });
    }
    const startedAt = performance.now();
    try {
      const value = await this._withTimeout(op, () => call(this.clientOf(native)));
      searchMetrics.measured(this.name, op, 'ok', (performance.now() - startedAt) / 1000);
      connection?.report();
      return value;
    } catch (e) {
      searchMetrics.measured(this.name, op, 'error', (performance.now() - startedAt) / 1000);
      const error = this.mapError(e, op);
      connection?.report(error);
      throw error;
    }
  }

  /**
   * Runs a call, failing when it takes longer than the timeout: opening the connection with
   * `SearchUnavailableError` (there is no connection yet), any other call with `SearchTimeoutError`,
   * which leaves the connection up. A value the call still gives after the timeout goes to `late`
   * (a client to close), if given; a failure there is logged.
   */
  private async _withTimeout<T>(
    op: string,
    call: () => Promise<T>,
    late?: (value: T) => Promise<void>,
  ): Promise<T> {
    const timeoutMs = this.resolved().timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    // The call runs in its scope (its signal and deadline); a synchronous throw of the driver is a
    // rejection of the call, never an exception that leaves the timer behind.
    const run = (deadline: number | undefined): Promise<T> =>
      callScope.run({ signal: controller.signal, deadline }, async () => call());
    if (!(timeoutMs > 0)) {
      return run(undefined);
    }
    let timer: NodeJS.Timeout | undefined;
    const state = { isExpired: false };
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        state.isExpired = true;
        const cls = op === 'connect' ? SearchUnavailableError : SearchTimeoutError;
        const error = new cls({ connection: this.name, driver: this.tech, op, timeoutMs });
        reject(error);
        // The work the caller gave up ends too, where the library takes the signal.
        controller.abort(error);
      }, timeoutMs);
    });
    const pending = run(Date.now() + timeoutMs);
    try {
      return await Promise.race([pending, expired]);
    } catch (e) {
      if (state.isExpired && late !== undefined) {
        // A call that fails late opened nothing; a client that fails to close is logged.
        pending.then(
          (value) =>
            Promise.resolve()
              .then(() => late(value))
              .catch((f: unknown) => {
                log.warn('a client that opened after the timeout failed to close', f, {
                  engine: this.name,
                  driver: this.tech,
                  op,
                });
              }),
          () => undefined,
        );
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  /** `SEARCH_EAGER`, once the config is loaded. */
  private _areaSettings(): SearchConfig | undefined {
    return config.isLoaded ? config.get(SearchConfig) : undefined;
  }

  /** @throws {DeveloperError} `leyyo.search.invalid-timeout`. */
  private _assertTimeout(timeoutMs: number | undefined): void {
    if (
      timeoutMs === undefined ||
      (Number.isInteger(timeoutMs) && timeoutMs >= 0 && timeoutMs <= MAX_TIMEOUT_MS)
    ) {
      return;
    }
    throw new DeveloperError(
      'leyyo.search.invalid-timeout',
      `timeoutMs is an integer from 0 to ${String(MAX_TIMEOUT_MS)}`,
      {
        connection: this.name,
        driver: this.tech,
        timeoutMs,
        max: MAX_TIMEOUT_MS,
        hint: `timeoutMs is how long a call may take, in whole milliseconds, 0 for no limit; a Node.js timer longer than ${String(MAX_TIMEOUT_MS)} ms (about 24.8 days) fires at once, so every call would time out.`,
        fix: `Give the "${this.name}" engine a timeoutMs from 0 to ${String(MAX_TIMEOUT_MS)} (SEARCH_<DRIVER>_TIMEOUT_MS or .configure({ timeoutMs })).`,
      },
    );
  }

  /** @throws {DeveloperError} `leyyo.search.invalid-index`. */
  private _assertIndex(index: string): void {
    if (!INDEX.test(index)) {
      throw new DeveloperError(
        'leyyo.search.invalid-index',
        'An index name is snake_case, 3 to 63 characters',
        {
          connection: this.name,
          driver: this.tech,
          index,
          hint: 'Index names become names of indexes, collections or tables in every engine; snake_case of 3 to 63 characters fits them all.',
          fix: "Name the index in lowercase snake_case, starting with a letter: ensureIndex('products', spec), ensureIndex('order_lines', spec).",
        },
      );
    }
  }

  /**
   * The name a driver on a database shared with other data (a collection, a table) gives an index
   * or a store of its own: the name after the prefix of the engine, `search_` when it has none, so
   * an index never takes the name of a collection or a table of the application.
   * @param prefix The prefix of the engine's options; `''` for none.
   * @param name An index name, or the name of the driver's own store (e.g. its records).
   * @param maxLength The longest name the database takes, when it has a limit.
   * @throws {DeveloperError} `leyyo.search.invalid-prefix`, `leyyo.search.long-index-name`.
   */
  protected prefixedName(prefix: string | undefined, name: string, maxLength?: number): string {
    const start = prefix ?? DEFAULT_PREFIX;
    if (!PREFIX.test(start)) {
      throw new DeveloperError(
        'leyyo.search.invalid-prefix',
        'A prefix of index names is snake_case, up to 30 characters',
        {
          connection: this.name,
          driver: this.tech,
          prefix: start,
          hint: 'The prefix starts the name of every collection or table the engine makes, so it has to be a valid name start in every database.',
          fix: `Give the "${this.name}" engine a prefix in lowercase snake_case starting with a letter (e.g. 'search_'), or '' for none.`,
        },
      );
    }
    const full = `${start}${name}`;
    if (maxLength !== undefined && full.length > maxLength) {
      throw new DeveloperError(
        'leyyo.search.long-index-name',
        `An index name with its prefix is longer than ${String(maxLength)} characters`,
        {
          connection: this.name,
          driver: this.tech,
          name: full,
          maxLength,
          hint: 'The database cuts longer names, so two indexes could end up with one name.',
          fix: `Shorten the index name or the prefix of the "${this.name}" engine.`,
        },
      );
    }
    return full;
  }

  /**
   * The shape of a declared index, for a driver that needs it outside `makeIndex`, `updateIndex`
   * and a search (e.g. to write fields of its own next to a document).
   * @throws {DeveloperError} `leyyo.search.invalid-index`, `leyyo.search.unknown-index`.
   */
  protected indexShape(index: string): SearchIndexShape {
    return this._knownShape(index);
  }

  /**
   * The shape of a declared index.
   * @throws {DeveloperError} `leyyo.search.invalid-index`, `leyyo.search.unknown-index`.
   */
  private _knownShape(index: string): SearchIndexShape {
    this._assertIndex(index);
    const shape = this._shapes.get(index);
    if (shape === undefined) {
      throw new DeveloperError(
        'leyyo.search.unknown-index',
        'The index is not declared in this process; call ensureIndex or define first',
        {
          connection: this.name,
          driver: this.tech,
          index,
          hint: 'The base checks every document, condition and sort against the fields of the index, so it must know them before the index is used.',
          fix: `Declare the index once at start, before using it: await engine.ensureIndex('${index}', { fields: { ... } }) to make it, or engine.define('${index}', { fields: { ... } }) when another process makes it.`,
        },
      );
    }
    return shape;
  }

  /** @throws {DeveloperError} `leyyo.search.invalid-spec`. */
  private _shapeOf(index: string, spec: SearchIndexSpec): SearchIndexShape {
    const invalid = (reason: string): DeveloperError =>
      new DeveloperError('leyyo.search.invalid-spec', `Invalid index spec: ${reason}`, {
        connection: this.name,
        driver: this.tech,
        index,
        hint: 'Every engine maps the fields of a spec to its own types; only known types and names fit all of them, and id is the key field of every index.',
        fix: "Name fields with a letter followed by letters, digits or _ (never id) and give each a type of text, keyword, number, boolean or date; arrays only of keyword, number or date: { fields: { name: 'text', tags: { type: 'keyword', isArray: true } } }.",
      });
    const fields: Record<string, SearchField> = {};
    for (const [name, given] of Object.entries(spec.fields)) {
      const parts = name.split('.');
      if (
        parts[0] === 'id' ||
        parts.length > MAX_NESTING ||
        parts.some((p) => !FIELD.test(p) || p.includes(JOIN))
      ) {
        throw invalid(
          `the field name ${name} is not a letter followed by letters, digits or single _, in at most ${String(MAX_NESTING)} parts joined with dots`,
        );
      }
      const own: SearchFieldSpec = typeof given === 'string' ? { type: given } : given;
      const field: SearchField = { type: own.type, isArray: own.isArray ?? false, weight: 1 };
      if (!(SearchFieldTypeItems as readonly string[]).includes(field.type)) {
        throw invalid(`unknown type ${field.type} of the field ${name}`);
      }
      if (field.isArray && !ARRAY_TYPES.includes(field.type)) {
        throw invalid(`a ${field.type} field cannot be an array (${name})`);
      }
      if (field.type !== 'text' && (own.language !== undefined || own.weight !== undefined)) {
        throw invalid(`only a text field has a language or a weight (${name})`);
      }
      const weight = own.weight ?? 1;
      if (!Number.isInteger(weight) || weight < 1 || weight > MAX_WEIGHT) {
        throw invalid(`the weight of ${name} is a whole number from 1 to ${String(MAX_WEIGHT)}`);
      }
      if (weight !== 1 && !this.hasFieldWeights) {
        throw this._unsupportedSetting(index, `weights of text fields (${name})`);
      }
      const language = own.language ?? (field.type === 'text' ? spec.language : undefined);
      fields[parts.join(JOIN)] = {
        ...field,
        weight,
        ...(language === undefined ? {} : { language: this._languageOf(index, language, invalid) }),
      };
    }
    if (!this.hasFieldLanguages) {
      const languages = new Set(
        Object.values(fields)
          .filter((f) => f.type === 'text')
          .map((f) => f.language),
      );
      if (languages.size > 1) {
        throw this._unsupportedSetting(index, 'text fields of different languages in one index');
      }
    }
    const names = Object.keys(spec.fields);
    const parent = names.find((n) => names.some((m) => m.startsWith(`${n}.`)));
    if (parent !== undefined) {
      throw invalid(`${parent} is a field and holds declared fields too`);
    }
    if (spec.typos !== undefined) {
      if (typeof spec.typos !== 'boolean') {
        throw invalid('typos is true or false');
      }
      if (!this.hasTypoSettings) {
        throw this._unsupportedSetting(index, 'typo settings');
      }
    }
    const synonyms = this._synonymsOf(index, spec.synonyms ?? [], invalid);
    return {
      fields,
      synonyms,
      ...(spec.typos === undefined ? {} : { typos: spec.typos }),
    };
  }

  /**
   * A language of the spec, when the engine has it.
   * @throws {DeveloperError} `leyyo.search.invalid-spec`, `leyyo.search.unsupported-setting`.
   */
  private _languageOf(
    index: string,
    language: SearchLanguage,
    invalid: (reason: string) => DeveloperError,
  ): SearchLanguage {
    if (!(SearchLanguageItems as readonly string[]).includes(language)) {
      throw invalid(`unknown language ${language}`);
    }
    if (!this.languages.includes(language)) {
      throw this._unsupportedSetting(index, `the language ${language}`);
    }
    return language;
  }

  /**
   * The synonyms of the spec in lower case.
   * @throws {DeveloperError} `leyyo.search.invalid-spec`, `leyyo.search.unsupported-setting`.
   */
  private _synonymsOf(
    index: string,
    given: unknown,
    invalid: (reason: string) => DeveloperError,
  ): string[][] {
    if (!Array.isArray(given) || given.length > MAX_SYNONYM_GROUPS) {
      throw invalid(`synonyms are a list of at most ${String(MAX_SYNONYM_GROUPS)} groups`);
    }
    const groups = (given as unknown[]).map((g) => {
      if (
        !Array.isArray(g) ||
        g.length < 2 ||
        g.length > MAX_SYNONYMS ||
        !g.every((w) => typeof w === 'string' && SYNONYM.test(w))
      ) {
        throw invalid(
          `a group of synonyms holds 2 to ${String(MAX_SYNONYMS)} single words of letters and digits`,
        );
      }
      return [...new Set((g as string[]).map((w) => searchMatcher.fold(w)))];
    });
    if (groups.length > 0 && !this.hasSynonyms) {
      throw this._unsupportedSetting(index, 'synonyms');
    }
    return groups;
  }

  /** The developer error of an index setting the engine cannot keep. */
  private _unsupportedSetting(index: string, what: string): DeveloperError {
    return new DeveloperError(
      'leyyo.search.unsupported-setting',
      `The ${this.tech} engine ${this.name} has no ${what}`,
      {
        connection: this.name,
        driver: this.tech,
        index,
        languages: this.languages,
        hint: 'Engines differ in how they read text; a setting the engine cannot keep is refused rather than ignored, so a search never behaves other than the spec says.',
        fix: 'Check engine.languages, engine.hasFieldLanguages, engine.hasFieldWeights, engine.hasSynonyms and engine.hasTypoSettings, and leave the setting out on this engine.',
      },
    );
  }

  /**
   * A document as the engine keeps it: fields without a value left out, dates as epoch
   * milliseconds.
   * @throws {DeveloperError} `leyyo.search.invalid-document`.
   * @see ISO 8601
   */
  private _storedOf(shape: SearchIndexShape, document: SearchDocument): SearchDocument {
    const invalid = (reason: string): DeveloperError =>
      new DeveloperError('leyyo.search.invalid-document', `Invalid document: ${reason}`, {
        connection: this.name,
        driver: this.tech,
        id: document.id,
        hint: 'A document is checked against the fields of its index, so every engine stores the same values the same way.',
        fix: 'Give each document an id of 1 to 200 letters, digits, - or _ and values of the declared field types (dates as ISO 8601 texts); undeclared fields hold only texts, numbers, booleans or arrays of them.',
      });
    if (typeof document.id !== 'string' || !ID.test(document.id)) {
      throw invalid('the id is 1 to 200 letters, digits, - or _');
    }
    const stored: Record<string, SearchValue> = { id: document.id };
    for (const [name, value] of this._flatOf(document, '', 1, invalid)) {
      const field = this._declaredField(shape, name);
      if (field === undefined) {
        const parts = name.split(JOIN);
        const parent = parts.findIndex(
          (_, i) => i > 0 && this._declaredField(shape, parts.slice(0, i).join(JOIN)) !== undefined,
        );
        if (parent > 0) {
          throw invalid(`${parts.slice(0, parent).join('.')} is a declared value, not an object`);
        }
        if (Object.keys(shape.fields).some((k) => k.startsWith(`${name}${JOIN}`))) {
          throw invalid(`${this._fieldNameOf(name)} holds declared fields; it is an object`);
        }
        if (!this._isValue(value)) {
          throw invalid(`the value of ${name} is not a text, a number, a boolean or an array`);
        }
        stored[name] = value;
        continue;
      }
      if (field.isArray) {
        if (!Array.isArray(value) || !value.every((v) => this._fits(field.type, v))) {
          throw invalid(`${name} is an array of ${field.type} values`);
        }
        stored[name] = value;
      } else if (!this._fits(field.type, value)) {
        throw invalid(`${name} is a ${field.type} value`);
      } else {
        stored[name] =
          field.type === 'date' ? Date.parse(value as string) : (value as SearchScalar);
      }
    }
    return stored as SearchDocument;
  }

  /**
   * The fields of a document or a nested object, flat: a nested name joined with `__`, fields
   * without a value left out.
   * @throws {DeveloperError} `leyyo.search.invalid-document` for a wrong name or too deep a nesting.
   */
  private _flatOf(
    object: SearchObject,
    prefix: string,
    depth: number,
    invalid: (reason: string) => DeveloperError,
  ): [string, unknown][] {
    const flat: [string, unknown][] = [];
    for (const [name, value] of Object.entries(object)) {
      if ((prefix === '' && name === 'id') || value === null || value === undefined) {
        continue;
      }
      if (!FIELD.test(name) || name.includes(JOIN)) {
        throw invalid(
          `the field name ${name} is not a letter followed by letters, digits or single _`,
        );
      }
      const path = prefix === '' ? name : `${prefix}${JOIN}${name}`;
      if (typeof value === 'object' && !Array.isArray(value)) {
        if (depth >= MAX_NESTING) {
          throw invalid(`fields nest ${String(MAX_NESTING)} levels deep at most`);
        }
        flat.push(...this._flatOf(value as SearchObject, path, depth + 1, invalid));
      } else {
        flat.push([path, value]);
      }
    }
    return flat;
  }

  /**
   * A document as callers see it: nested fields as objects, dates as ISO 8601 times in UTC.
   * @see ISO 8601
   */
  private _givenOf(shape: SearchIndexShape, document: SearchDocument): SearchDocument {
    const given: Record<string, SearchValue | Record<string, unknown>> = {};
    for (const [name, value] of Object.entries(document)) {
      if (value === null || value === undefined) {
        continue;
      }
      const shown =
        this._declaredField(shape, name)?.type === 'date' && typeof value === 'number'
          ? new Date(value).toISOString()
          : value;
      const parts = name.split(JOIN);
      const last = parts.pop() ?? name;
      let into: Record<string, unknown> = given;
      for (const part of parts) {
        const next = into[part];
        if (typeof next !== 'object' || next === null || Array.isArray(next)) {
          into[part] = {};
        }
        into = into[part] as Record<string, unknown>;
      }
      into[last] = shown;
    }
    return given as SearchDocument;
  }

  /**
   * A declared field by its key; only the index's own fields, so a name such as `toString` or
   * `constructor` is no field.
   */
  private _declaredField(shape: SearchIndexShape, key: string): SearchField | undefined {
    return Object.hasOwn(shape.fields, key) ? shape.fields[key] : undefined;
  }

  /** The name of a field as drivers see it: `address.city` as `address__city`. */
  private _fieldKeyOf(name: string): string {
    return name.includes(JOIN) ? '' : name.split('.').join(JOIN);
  }

  /** The name of a field as callers see it: `address__city` as `address.city`. */
  private _fieldNameOf(key: string): string {
    return key.split(JOIN).join('.');
  }

  /**
   * A limit or an offset as an integer: a finite number rounded to the nearest one, anything else
   * (missing, not a number, `NaN`, infinite) the default. The range is corrected by the caller.
   */
  private _integerOf(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback;
  }

  /** @throws {DeveloperError} `leyyo.search.invalid-id`. */
  private _assertIds(index: string, ids: readonly string[]): void {
    const wrong = ids.find((i) => typeof i !== 'string' || !ID.test(i));
    if (wrong !== undefined) {
      throw new DeveloperError(
        'leyyo.search.invalid-id',
        'An id is 1 to 200 letters, digits, - or _',
        {
          connection: this.name,
          driver: this.tech,
          index,
          id: wrong,
          hint: 'Document ids are keys in every engine; this form is the one all of them accept.',
          fix: "Pass ids as texts of 1 to 200 letters, digits, - or _, as they were given to upsert: engine.get('products', ['p-1', 'p-2']).",
        },
      );
    }
  }

  /**
   * The request as drivers receive it. Everything in it may come from a user, so a mistake is a
   * `SearchRequestError` (422), and a limit or an offset out of range is corrected (`g:pag.2.7`).
   * @throws {SearchRequestError} for a request that does not fit the index.
   */
  private _queryOf(index: string, shape: SearchIndexShape, request: SearchRequest): SearchQuery {
    const invalid = (reason: string): SearchRequestError =>
      new SearchRequestError({ connection: this.name, driver: this.tech, index, reason });
    const query = request.query ?? '';
    if (typeof query !== 'string') {
      throw invalid('the query is a text');
    }
    const asked = {
      limit: this._integerOf(request.limit, DEFAULT_LIMIT),
      offset: this._integerOf(request.offset, 0),
    };
    // Out of range is corrected, never refused (pag.2.7): the result says what was used.
    const limit = Math.min(Math.max(asked.limit, 1), MAX_LIMIT);
    const offset = Math.min(Math.max(asked.offset, 0), MAX_WINDOW - limit);
    const where = (request.where ?? []).map((w) => this._whereItemOf(shape, w, invalid, 1));
    const orderBy: SearchOrder[] = [];
    for (const order of request.orderBy ?? []) {
      const key = this._fieldKeyOf(order.name);
      const field = order.name === 'id' ? ID_FIELD : this._declaredField(shape, key);
      if (field === undefined || field.isArray || !SORT_TYPES.includes(field.type)) {
        throw invalid(`${order.name} is not a declared keyword, number or date field to sort by`);
      }
      if (!(SearchDirectionItems as readonly string[]).includes(order.direction)) {
        throw invalid(`unknown direction ${order.direction}`);
      }
      if (orderBy.some((o) => o.name === order.name)) {
        throw invalid(`${order.name} is sorted by twice`);
      }
      orderBy.push({ name: key, direction: order.direction });
    }
    const trimmed = query.trim();
    if (orderBy.length > 0 || trimmed === '') {
      if (!orderBy.some((o) => o.name === 'id')) {
        orderBy.push({ name: 'id', direction: 'asc' });
      }
    }
    // A caller without types may give anything.
    const given: unknown = request.facets ?? [];
    if (!Array.isArray(given) || given.length > MAX_FACETS) {
      throw invalid(`facets are a list of at most ${String(MAX_FACETS)} fields`);
    }
    const facets = given as readonly string[];
    if (facets.length > 0 && !this.hasFacets) {
      throw new DeveloperError(
        'leyyo.search.unsupported-filter',
        `The ${this.tech} engine ${this.name} counts no facets`,
        {
          connection: this.name,
          driver: this.tech,
          hint: 'Engines differ in what they count; facets the engine cannot count are refused rather than left out.',
          fix: 'Check engine.hasFacets, and search without facets on this engine.',
        },
      );
    }
    for (const name of facets) {
      const field = this._declaredField(shape, this._fieldKeyOf(name));
      if (field === undefined || (field.type !== 'keyword' && field.type !== 'boolean')) {
        throw invalid(`${name} is not a declared keyword or boolean field to count`);
      }
      if (field.isArray && !this.hasArrayFacets) {
        throw new DeveloperError(
          'leyyo.search.unsupported-filter',
          `The ${this.tech} engine ${this.name} counts no facets of an array field (${name})`,
          {
            connection: this.name,
            driver: this.tech,
            field: name,
            hint: 'The engine groups an array as one value, so its values cannot be counted one by one.',
            fix: 'Check engine.hasArrayFacets, and count facets of single fields on this engine.',
          },
        );
      }
    }
    if (new Set(facets).size !== facets.length) {
      throw invalid('a facet is asked for twice');
    }
    return {
      query: trimmed,
      where,
      orderBy,
      limit,
      offset,
      facets: facets.map((f) => this._fieldKeyOf(f)),
      shape,
    };
  }

  /**
   * An item of `where` as drivers receive it: a clause, or a group of them.
   * @throws {DeveloperError} `leyyo.search.unsupported-filter` for a group or an operator the
   * engine has not.
   */
  private _whereItemOf(
    shape: SearchIndexShape,
    item: SearchWhere,
    invalid: (reason: string) => SearchRequestError,
    depth: number,
  ): SearchFilter {
    // A caller without types may give anything.
    if (typeof item !== 'object' || (item as unknown) === null) {
      throw invalid('a condition is an object');
    }
    if ('or' in item || 'and' in item) {
      const join = 'or' in item ? 'or' : 'and';
      const items = 'or' in item ? item.or : item.and;
      if (!Array.isArray(items) || items.length === 0) {
        throw invalid(`a group of ${join} holds at least one condition`);
      }
      if (depth > MAX_DEPTH) {
        throw invalid(`groups go ${String(MAX_DEPTH)} levels deep at most`);
      }
      if (!this.hasFilterGroups) {
        throw this._unsupported(`groups of conditions (${join})`);
      }
      return {
        join,
        items: items.map((i: SearchWhere) => this._whereItemOf(shape, i, invalid, depth + 1)),
      };
    }
    const clause = this._clauseOf(shape, item, invalid);
    if (!this.filterOps.includes(clause.op)) {
      throw this._unsupported(`the operator ${clause.op}`);
    }
    return clause;
  }

  /** The developer error of a filter the engine cannot run. */
  private _unsupported(what: string): DeveloperError {
    return new DeveloperError(
      'leyyo.search.unsupported-filter',
      `The ${this.tech} engine ${this.name} has no ${what}`,
      {
        connection: this.name,
        driver: this.tech,
        supported: this.filterOps,
        hint: 'Engines differ in what their filters do; one the engine cannot run is refused rather than ignored, so a search never finds more than it asked for.',
        fix: 'Check engine.filterOps and engine.hasFilterGroups, and filter without it, or use an engine that has it.',
      },
    );
  }

  /** A condition as drivers receive it. */
  private _clauseOf(
    shape: SearchIndexShape,
    condition: SearchCondition,
    invalid: (reason: string) => SearchRequestError,
  ): SearchClause {
    const { name, op, values } = condition;
    const key = this._fieldKeyOf(name);
    const field = name === 'id' ? ID_FIELD : this._declaredField(shape, key);
    if (field === undefined) {
      throw invalid(`${name} is not a declared field`);
    }
    if (!(SearchFilterOpItems as readonly string[]).includes(op)) {
      throw invalid(`unknown operator ${op}`);
    }
    const allowed = field.isArray ? ARRAY_OPS : SINGLE_OPS[field.type];
    if (!allowed.includes(op)) {
      throw invalid(`${op} does not fit the ${field.type} field ${name}`);
    }
    if (!Array.isArray(values)) {
      throw invalid(`the values of ${name} are an array`);
    }
    const count = ONE_VALUE.includes(op)
      ? 1
      : op === 'between'
        ? 2
        : NO_VALUE.includes(op)
          ? 0
          : undefined;
    if (count === undefined ? values.length === 0 : values.length !== count) {
      throw invalid(`wrong number of values for ${op} on ${name}`);
    }
    if (!values.every((v) => this._fits(field.type, v))) {
      throw invalid(`a value for ${name} is not a ${field.type} value`);
    }
    if (op === 'matches') {
      this._checkPattern(name, String(values[0]));
    }
    return {
      name: key,
      op,
      values:
        field.type === 'date'
          ? condition.values.map((v) => Date.parse(v as string))
          : [...condition.values],
      type: field.type,
      isArray: field.isArray,
    };
  }

  /**
   * Checks a `matches` value: a wildcard pattern of at most `SEARCH_PATTERN_MAX_LENGTH`
   * characters, never a regular expression (`/.../`), which no engine here takes.
   * @throws {SearchPatternLengthError} for a longer one.
   * @throws {SearchRegexRefusedError} for a regular expression.
   */
  private _checkPattern(field: string, pattern: string): void {
    // A search pattern may hold what a user typed: kept only where logs mask it.
    if (pattern.length > SEARCH_PATTERN_MAX_LENGTH) {
      throw new SearchPatternLengthError({
        field,
        limit: SEARCH_PATTERN_MAX_LENGTH,
        $sensitive: { pattern },
      });
    }
    if (pattern.length > 1 && pattern.startsWith('/') && pattern.endsWith('/')) {
      throw new SearchRegexRefusedError({ field, $sensitive: { pattern } });
    }
  }

  /**
   * Whether a single value fits a field type; a date is an ISO 8601 time.
   * @see ISO 8601
   */
  private _fits(type: SearchFieldType, value: unknown): boolean {
    switch (type) {
      case 'text':
      case 'keyword':
        return typeof value === 'string';
      case 'number':
        return typeof value === 'number' && Number.isFinite(value);
      case 'boolean':
        return typeof value === 'boolean';
      case 'date':
        return (
          typeof value === 'string' && ISO_TIME.test(value) && !Number.isNaN(Date.parse(value))
        );
    }
  }

  /** Whether a value of an undeclared field can be kept. */
  private _isValue(value: unknown): value is SearchValue {
    if (Array.isArray(value)) {
      return (
        value.every((v) => typeof v === 'string') ||
        value.every((v) => typeof v === 'number' && Number.isFinite(v))
      );
    }
    return (
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))
    );
  }
}
