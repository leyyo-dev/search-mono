<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
                                              ░██
                                              ░██
 ░███████  ░███████ ░██████  ░██░████░███████ ░████████
░██       ░██    ░██     ░██ ░███   ░██    ░██░██    ░██
 ░███████ ░█████████░███████ ░██    ░██       ░██    ░██
       ░██░██      ░██   ░██ ░██    ░██    ░██░██    ░██
 ░███████  ░███████ ░█████░██░██     ░███████ ░██    ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 search
🟩 full-text-search
🟩 search-engine
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/search

The search base of the Leyyo platform: named engines, indexes with typed fields, documents,
full-text search with the filters, sorts and pages of the leyyo list filters, one set of errors, a
memory engine and the shared driver tests with their helpers (`@leyyo/search-testing`:
`searchSuite`, `searchKeys`). Drivers extend `SearchBase`; the application attaches them
(`.configure(...)` with the options or the driver's config, `SEARCH_{DRIVER}_*`) and injects them
with `@InjectSearch`. An engine opens on its first call, or at bootstrap when it is eager ([When an
engine opens](#when-an-engine-opens)).

```ts
import { InjectSearch, SearchMemory, type SearchBase } from '@leyyo/search';

SearchMemory.named('catalog').configure({}); // `main` without a name

class ProductSearch {
  @InjectSearch('catalog')
  accessor catalog!: SearchBase;

  async start(): Promise<void> {
    await this.catalog.ensureIndex('products', {
      fields: {
        name: 'text',
        brand: 'keyword',
        price: 'number',
        isActive: 'boolean',
        createdAt: 'date',
        tags: { type: 'keyword', isArray: true },
      },
    });
  }

  async find(query: string) {
    return this.catalog.search('products', {
      query,
      where: [{ name: 'price', op: 'between', values: [10, 50] }],
      orderBy: [{ name: 'createdAt', direction: 'desc' }],
      limit: 20,
      offset: 0,
    });
    // { items: [{ id, name, brand, ... }], limit: 20, offset: 0, total }
  }
}
```

- An index is used once it is declared in the process: `ensureIndex` declares it and makes it (or
  adds new fields to it), `define` only declares it, for a process that uses an index another one
  makes. The base checks every document, condition and sort against the fields.
- A field of a nested object is declared with dots, `'address.city': 'keyword'`, and the
  documents hold the object: `{ id: 'p1', address: { city: 'Izmir' } }` (4 levels at most, no
  arrays of objects). Conditions, sorts, facets and highlights name it with dots too. Drivers
  receive documents flat, the parts joined with `__` (`address__city`), so no field name holds
  `__`, and a field is never both a value and an object (search-t165).
- An index spec may set how its text is read, on the engines that can (`engine.languages`,
  `hasFieldLanguages`, `hasFieldWeights`, `hasSynonyms`, `hasTypoSettings`); another refuses the
  spec with `leyyo.search.unsupported-setting` rather than ignore it:
  - `language` (`en`, `tr`, `de`, `fr`, `es`, `it`, `pt`, `nl`, `ru`) for every text field, or
    per field (`body: { type: 'text', language: 'tr' }`): stems and stop words of that language;
  - `weight` of a text field, 1 to 10: a match there counts more;
  - `synonyms: [['sofa', 'couch']]`: a word of a group finds the others;
  - `typos: true | false`: whether a word also finds words a letter or two away; the engine's own
    way when not given.

  | Engine                          | Languages                       | Weights    | Synonyms | Typos |
  | ------------------------------- | ------------------------------- | ---------- | -------- | ----- |
  | Elasticsearch, OpenSearch, Solr | all, per field                  | yes        | yes      | yes   |
  | PostgreSQL                      | all, per field                  | 4 classes  | yes      | -     |
  | MongoDB, Couchbase              | all, per field                  | yes        | yes      | yes   |
  | Typesense, Azure                | all, per field                  | yes        | yes      | yes   |
  | Redis, Manticore                | all, one per index              | yes        | yes      | yes   |
  | Algolia                         | all, one per index (no stems)   | order only | yes      | yes   |
  | Meilisearch                     | -                               | order only | yes      | yes   |
  | Orama                           | `en`, one per index             | yes        | yes      | yes   |
  | FlexSearch                      | `en`, `de`, `fr`, one per index | -          | yes      | -     |
  | MiniSearch, Fuse.js             | -                               | yes        | yes      | yes   |
  | memory                          | -                               | -          | -        | -     |

  Synonyms are mostly expanded in the query, so they change at once; a field's language often
  cannot change on an existing index (each driver's README says what `ensureIndex` changes in
  place).

- `text` fields are searched by the query: a document matches when it has every word of the query,
  the last one also as a prefix; how words are matched (typos, stems, languages) is the engine's.
  A query with no letter or digit (`"!!!"`) has no word and finds nothing, without asking the
  engine; an empty query finds every document.
- The request may come straight from a user (the `pag` rule): a condition, sort or facet that does
  not fit the index (an undeclared field, an unknown operator or one of another type, wrong
  values) is a `SearchRequestError` (422) with the `reason`, never a developer error (search-t152).
  The other types are filtered and sorted; `date` values are ISO 8601 times.
- `where` joins its conditions with AND; a group joins its own with OR or AND, as deep as five
  levels: `where: [{ name: 'lang', op: 'in', values: ['en', 'de'] }, { or: [{ name: 'isDraft',
op: 'eq', values: [true] }, { name: 'year', op: 'gt', values: [2021] }] }]`. `null` and
  `not-null` (no values) find the documents without a field and with it (a document never keeps a
  `null`; search-t96, search-t71). On a keyword, `starts`, `contains` and `matches` (a pattern of `*` and `?`) compare the
  text, case-sensitive; every other character of a value is taken as it is, escaped for the
  engine. A `matches` pattern has at most `SEARCH_PATTERN_MAX_LENGTH` (100) characters
  (`SearchPatternLengthError` otherwise) and is never a regular expression: `/.../` is refused
  with `SearchRegexRefusedError` (search-t109, search-t151). In the process (`searchMatcher`) it runs in linear time. An engine that cannot run a group or an operator refuses the search with
  a `DeveloperError` (`leyyo.search.unsupported-filter`) rather than ignore it;
  `engine.filterOps` and `engine.hasFilterGroups` say what it runs:

  | Engine                                                                                                      | Not supported                         |
  | ----------------------------------------------------------------------------------------------------------- | ------------------------------------- |
  | memory, FlexSearch, Fuse.js, Orama, MiniSearch, PostgreSQL, Elasticsearch, OpenSearch, MongoDB, Solr, Redis | -                                     |
  | Meilisearch                                                                                                 | text operators (experimental there)   |
  | Manticore                                                                                                   | text operators (keywords kept as hex) |
  | Couchbase                                                                                                   | `null`, `not-null`                    |
  | Azure AI Search                                                                                             | text operators                        |
  | Typesense                                                                                                   | text operators, `null`, `not-null`    |
  | Algolia                                                                                                     | groups, text operators, `null`        |

  Redis finds missing fields with `INDEXMISSING` (Redis 7.4+), which an index made before this
  version lacks; make it again for `null`.

- `facets: ['lang', 'tags']` counts the values of keyword and boolean fields (arrays too, each
  value once per document) over every match, the 100 most frequent:
  `result.facets` is `{ lang: { en: 12, tr: 4 }, tags: { sea: 7 } }` (a boolean as `true` /
  `false`), there only when asked for (search-t98, search-t411); a value named `constructor` or
  `__proto__` is counted like any other (search-t481; wrong or missing before 2026-12-25). `engine.hasFacets` says whether the engine counts them,
  `engine.hasArrayFacets` whether it counts arrays; another refuses with
  `leyyo.search.unsupported-filter`. Every engine counts them but Azure AI Search and Algolia (not
  run here yet, without an account); Manticore counts no array (its JSON GROUP BY takes an array
  as one value), and Redis counts an array's values one by one (`FT.TAGVALS`). A Typesense index
  made before keywords and booleans were facets needs to be made again for them.
- `highlight: {}` marks the words of the query in the text fields of the page:
  `result.highlights` is `{ a: { title: 'Quiet <em>harbor</em> lighthouse' } }`, per id and field,
  only where a word matched. `pre` and `post` set the marks (`<em>` / `</em>` by default),
  `snippetWords` cuts a field to that many words around its first match (`…` where it is cut),
  and the text is HTML-escaped before it is marked unless `isHtmlEscaped: false`. The marking is
  done here, the same on every engine: a word of the query, the last one also as a prefix,
  compared in lower case; the typos and stems an engine also matches are not marked. A tag in the
  text (`<b>`, `</b>`, `<a href="x">`) is no word and is kept whole, so a snippet never ends
  inside one (search-t419).
- Without a sort a search with a query gives the best matches first; one without a query is sorted
  by `id`. `limit` is 1 to 250 (20 by default), `offset + limit` at most 1000; a value outside is
  corrected to the nearest allowed one and the search goes on (the `pag` rule), and the result
  gives the `limit` and `offset` it used. A fraction is rounded to the nearest integer; a value
  that is no finite number is the default.
- Writes are visible to searches when `upsert` and `delete` return. A bulk load that need not
  read its writes at once passes `{ isWaiting: false }`: Elasticsearch and OpenSearch skip the
  refresh, Meilisearch and Algolia their task, MongoDB and Couchbase the wait for their search
  index, Solr commits within a second; the writes show
  after the engine's own refresh. A large write goes in requests of `batchSize` documents (500 by
  default, up to 10 000), one after another: `upsert(index, documents, { batchSize: 1000 })`.

The memory implementation is `SearchMemory`, exported from `@leyyo/search` and, like the memory
implementations of the other leyyo data sources, from `@leyyo/search/testing`: it reads every document, matches each word of
the query as the start of a word, and has no typo tolerance or stemming. `searchMatcher` filters,
sorts and pages documents in the process for the drivers that keep them there; its `words` splits
a text into runs of letters and digits with their combining marks, folded by `fold` (composed,
lowercase, the Turkish `İ` as `i`: `İzmir`, `IZMIR` and `izmir` are one word; the dotless `ı` stays
its own letter, so `ISPARTA` finds `isparta`, not `ısparta`).

The drivers on a database the application may share (MongoDB, Couchbase, PostgreSQL) name every
collection or table they make after the index behind a sealed `prefix`, `search_` by default
(`prefixedName`), and never take one they did not make for an index (search-t359, search-t360, search-t361); Redis has its `keyPrefix`.
`searchQueryDsl` turns a search into the query DSL that Elasticsearch and OpenSearch share (the
query, the sort, the facet aggregations and their counts) and an index shape into its mapping, as
plain JSON, for the drivers of both.

## Records

A record is a small keyed text the driver keeps beside the indexes (`leyyo_search_records`), for leases
and locks across processes; `@leyyo/search-migrate` keeps its lease and its history in two of them.

```ts
if (catalog.hasRecords) {
  const taken = await catalog.setRecordIf('lease:reindex', undefined, `${pod}|${until}`);
}
```

- `setRecordIf(key, expected, next)` writes only while the record holds `expected` (`undefined`:
  while it is missing), atomically; `next` `undefined` removes it. A write that lost to another is
  `false`, as a value that differs is.
- Each engine writes atomically in its own way: a version (`op_type: create`, `if_seq_no` on
  Elasticsearch and OpenSearch, `_version_` on Solr), a duplicate key or a matched count (MongoDB,
  PostgreSQL), a CAS (Couchbase), one script (Redis); the engines in the process (memory,
  FlexSearch, Fuse.js, MiniSearch, Orama) keep them in the connection's memory.
- A record call is a call on the engine, on every engine: an engine left for its first call opens
  on its first record call, an optional engine that is down fails it at once with
  `SearchUnavailableError`, and it is measured (`get-record`, `set-record`). So the lease and the
  history of a migration or a seed run are its first use of the engine, in the process as on a
  server. An engine not attached to a host (`SearchHost`) keeps its records in the process without
  opening.
- Meilisearch, Typesense, Algolia, Azure AI Search and Manticore have no conditional write:
  `hasRecords` is `false` and the records are refused (`leyyo.search.no-compare-and-set`).
- Keys are letters, digits and `:._-`, at most 200 characters (`leyyo.search.invalid-record-key`).
- The shared suite checks them (`[n.20] records`, skipped on an engine without).

## Hooks

`searches.hook(...)` attaches a hook, so an application that comes later (a registry, a server of
its own) learns which engine connections the service opens and closes (`docs/hooks.md` of
leyyo/common-mono). It takes a `SearchHook` (`opened`, `closed`) or a `HookTransport` of
`@leyyo/core`, whose `send` gets the channels `search.opened` and `search.closed`:

```ts
searches.hook({ opened: (e) => registry.opened(e), closed: (e) => registry.closed(e) });
searches.hook(transport, { digestKey: { id: 'k1', secret: hookKey } }); // a HookTransport
```

`opened` (`SourceOpened` of `@leyyo/core`) tells the area, the driver, its class and the name;
whether options or a config were given (with the config's section and where each key came from,
never a value); the resolved options with every `@Secret()` field of the driver's config as an
HMAC-SHA256 digest made with `digestKey` (left out without a key); the fields only code gives, named
in `omitted`; whether `.native(...)` was given (never its values) and, for a driver built on another
repo's driver (couchbase and mongo: `document`, postgres: `sql`, redis: `cache`) that shares an
attached connection of it (`dsr.5.5`), `sharedWith`, its area and name (search-t159, search-t160, search-t412). `closed` (`SourceClosed`)
tells how long the connection was open.

A hook is attached at three levels (section 1.1 of `docs/hooks.md` of leyyo/common-mono):
`sourceHooks.hook(h)` of `@leyyo/core` for every data source of the process, `searches.hook(h)` for
every search connection, and `.hook(h)` of a setup for that connection only. A connection with
hooks of its own sends its events only to them and skips the defaults (every data source, the
area); a default attached with `{ override: true }` takes its events too, and its own hooks are
skipped then. `.hook(...)` is the one setup method that may be called several times; each call
adds a hook:

```ts
SearchMeili.named('products').configure(SearchMeiliConfig).hook(auditHook);
```

A hook runs after the work and is never awaited by it; a failing hook is logged and dropped, so it
never fails `connect` or `close` (test-t32). Nothing is built while no hook is attached. Only the application
attaches.

## When an engine opens

`SearchHost` reads and checks the config of every attached engine at bootstrap, then opens only
the eager ones; the others stay closed until they are used.

| Engine                                                                         | Opens                                                                  |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| eager: `.configure({ eager: true })`, `SEARCH_{DRIVER}_EAGER`, `SEARCH_EAGER`  | at bootstrap                                                           |
| `SearchMemory`, unless `eager: false`                                          | at bootstrap                                                           |
| any other, the in-process drivers too (FlexSearch, Fuse.js, Orama, MiniSearch) | on its first call (a search, a write, `ensureIndex`, a record, a ping) |

```ts
SearchMeili.configure({ url, apiKey, eager: true }); // opens at bootstrap
SearchMemory.named('scratch').configure({ eager: false }); // opens on its first call
```

- An engine that opens on its first call loads its driver's library then (the driver imports it
  with `await import(...)`), so a service whose engine is never used never loads its SDK (search-t366). That
  first call pays the connect and the load, and a wrong secret or an unreachable server shows on
  it, not at start; a wrong config still stops the start. Concurrent first calls share one open.
- An engine may be attached later than that: inside a bootstrap or a ready hook of the
  application (a driver chosen by the config, loaded with `await import(...)`), or while the
  application runs. `SearchHost` takes it in as it is attached, nothing to declare: its first
  call opens it, it has its health check and closes at shutdown. During the start its config is
  checked and an eager one opened before the application runs, so a wrong key or an unreachable
  server still stops the start (the `ready` or `verify` hook `SearchHost.connectLate`); while the
  application runs such a failure is logged as an error and the call fails
  (search-t422 … search-t427, search-t429). `@OnBootstrap({ before: [SearchHost] })` is not needed for it (it works too, search-t428). The
  module of `@leyyo/search` (or a driver) must be imported before `lifecycle.start()`, as for every
  class with hooks: a host first loaded by an `import()` inside a hook never joins the start.
- A required engine whose first open fails gives that call the error of its open (the error class
  mapped from the library's error); it is not marked down, so its next call tries to open it again.
  An optional one (`.optional()`) is marked down, as when it fails at bootstrap: its calls fail at
  once with `SearchUnavailableError` and it is opened again in the background.
- `SEARCH_EAGER` (`SearchConfig`, `SEARCH_CONFIG`) wins over `SEARCH_{DRIVER}_EAGER` and `eager`
  of every engine, the memory engine's default included: `true` opens every engine at bootstrap,
  `false` leaves every engine for its first call. Turn it on where a wrong secret should stop the
  start rather than fail the first search.
- An optional engine not yet open is healthy: its check `search-<name>` answers `UP` with
  `{ connection: 'idle' }` and does not open it. A required one (the default) is opened by its
  check, so a server that is down reads `DOWN` before the first call (search-t369).
- `.native` of an engine that has not opened yet throws `leyyo.search.not-open`, whose hint says
  how it opens: await `engine.connect()` first, read it after a call, or make the engine eager. The
  memory engine is eager by default, so its `native` reads right after the start.
- A driver says what it does with its server in `static direction`: `outbound` for every search
  engine, so nothing inbound may be mounted on one.
- `SEARCH_MIGRATE_ON_START` of `@leyyo/search-migrate` opens every attached engine at start, before
  it migrates.
- A config reference the driver cannot read is a developer error with core's keys, the same in every
  area: `leyyo.core.config.no-config` when the setup is built (`.attach()`, or the start for a setup
  that is not attached) and the driver has no config, so it takes options only, or its config is not
  a `@Config` class (for a name other than `main`); `leyyo.core.config.wrong-config` when the
  options are read at start and the reference names another driver's config. Both carry `area`
  (`search`) and `name` (the engine) in their params; `wrong-config` adds `expected` and `actual`,
  the two config classes.

### Connection scope

`connectionScope` of the options (`SearchOptions`, a `SearchConnectionScope`) says how long the
client lives: `process` (the default) opens it once (at bootstrap when an engine is eager, else on
its first call) and shares it with every call until shutdown, so `native` is one object for the
process. `request` is for runtimes that forbid reusing a socket across requests (Cloudflare
Workers): one client per request, so `native` belongs to the request that reads it and is never kept
in a field or across requests. `engine.connectionScope` tells the scope, once the config is loaded
for an engine that reads its config.

- It is given in code only (`.configure({ connectionScope })`): no driver config reads it, since it
  follows the runtime, not the deployment.
- Every driver runs `process` only today, the in-process ones (FlexSearch, Fuse.js, Orama,
  MiniSearch) and `SearchMemory` included. `request` on one is the developer error
  `leyyo.search.unsupported-scope`, never ignored: at `.attach()` for options in code, or at start
  when a driver turns the values of its config into options that ask for it (search-t378). A driver that runs per
  request adds `request` to its `connectionScopes`.
- The scope does not change when an engine opens: a `process` engine is still left for its first
  call unless it is eager.
- A engine of the `request` scope never opens at start, also on a driver that opens at start by
  default: `eager: true` in its options, or `SEARCH_{DRIVER}_EAGER` in its driver's config, is the
  developer error `leyyo.search.eager-request`, at `.attach()` for options in code or at start for a
  config, and `SEARCH_EAGER=true` fails the start with it too while such a engine is attached (search-t379).
- A driver that shares an attached connection of another repo's driver (`dsr.5.5`: PostgreSQL,
  MongoDB, Couchbase, Redis) takes `connectionScope: 'process'` as the default it is when it
  compares the parameters: named on one side only, the connection is still shared.

## Optional connections

Every connection is required: an eager one that cannot open at bootstrap stops the start, any other
fails its first call with the error of its open and is tried again on the next. A connection the
application can run without says so where it is defined:

```ts
SearchMeili.named('products').configure(SearchMeiliConfig).optional();
```

When it cannot open (at bootstrap or on its first call), it is logged once as down (`connections` of
`@leyyo/core`) and tried again in the background; its operations fail at once with
`SearchUnavailableError` until it is back, logged once too. An operation that fails with
`SearchUnavailableError` marks it down the same way; refused credentials or grants
(`SearchAuthenticationError`, 500) and a call that ran out of time (`SearchTimeoutError`, 504) fail
that call only. Its health check shows `required: false`, and `usedBy` lists the classes that inject
it (`@InjectSearch`).

## Health and metrics

`SearchHost` gives every engine a non-critical health check, `search-<name>` (`ping()` once the
engine is open; before, `UP` with `{ connection: 'idle' }` for an optional engine, while a
required one is opened by the check), through `healthChecks` of `@leyyo/core`,
and `searchMetrics` measures the operations through `metricFactory` of `@leyyo/core`, in the base,
so every driver is covered:

| Metric                              | Labels                       |
| ----------------------------------- | ---------------------------- |
| `search_operations_total`           | `connection`, `op`, `result` |
| `search_operation_duration_seconds` | `connection`, `op`           |

`op` is `ensure-index`, `has-index`, `drop-index`, `upsert`, `get`, `delete`, `count`, `search`,
`get-record`, `set-record` or `ping`; `result` is `ok` or `error`. Index names, document ids and query text are never labels (search-t168).
The checks run and the metrics reach the metrics endpoint once the application imports
`@leyyo/app-infra`, which plugs into these contracts; without it nothing is checked or measured.

<!-- lists:start -->

## Environment variables

| Key            | Type                 | Default    | Secret | Aliases |
| -------------- | -------------------- | ---------- | ------ | ------- |
| `SEARCH_EAGER` | boolean \| undefined | (optional) |        |         |

`SearchConfig` (`SEARCH_CONFIG`), for every search engine of the process; it wins over the same
key of a driver's config (`SEARCH_{DRIVER}_EAGER`) and over `.configure(...)`.

## Errors

The error classes the package defines.

| Error                       | Status | Extends                     | Message                                                                     |
| --------------------------- | ------ | --------------------------- | --------------------------------------------------------------------------- |
| `SearchAuthenticationError` | 500    | `BaseError`                 | Search engine {{connection}} refused the credentials or a grant ({{op}})    |
| `SearchEngineError`         | 500    | `BaseError`                 | Search engine {{connection}} failed ({{op}})                                |
| `SearchPatternLengthError`  | 422    | `UnprocessableContentError` | The pattern of {{field}} is longer than {{limit}} characters                |
| `SearchQueryError`          | 500    | `BaseError`                 | Search engine {{connection}} could not run the call ({{op}})                |
| `SearchQuotaError`          | 429    | `TooManyRequestsError`      | Search engine {{connection}} refused the call: a limit was reached ({{op}}) |
| `SearchRegexRefusedError`   | 422    | `UnprocessableContentError` | The pattern of {{field}} may not be a regular expression                    |
| `SearchRequestError`        | 422    | `UnprocessableContentError` | The {{index}} search is invalid: {{reason}}                                 |
| `SearchTimeoutError`        | 504    | `GatewayTimeoutError`       | Search engine {{connection}} did not finish the call in time ({{op}})       |
| `SearchUnavailableError`    | 503    | `ServiceUnavailableError`   | Search engine {{connection}} is unavailable ({{op}})                        |

## Developer error codes

The codes of the `DeveloperError`s the package throws: a mistake in the code or its setup, never a runtime failure.

| Code                               | Message                                                                                                                                                           |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `leyyo.search.ambiguous-share`     | Several connections have the parameters of this search engine                                                                                                     |
| `leyyo.search.duplicate-name`      | A search engine of this name is already attached                                                                                                                  |
| `leyyo.search.eager-request`       | \<driver> (\<name>) opens a client per request and cannot open at start (\<given>)                                                                                |
| `leyyo.search.invalid-document`    | A document id is given twice / Invalid document: \<reason>                                                                                                        |
| `leyyo.search.invalid-id`          | An id is 1 to 200 letters, digits, - or _                                                                                                                         |
| `leyyo.search.invalid-index`       | An index name is snake_case, 3 to 63 characters                                                                                                                   |
| `leyyo.search.invalid-name`        | A search engine name is kebab-case                                                                                                                                |
| `leyyo.search.invalid-prefix`      | A prefix of index names is snake_case, up to 30 characters                                                                                                        |
| `leyyo.search.invalid-record-key`  | Invalid record key: \<key>                                                                                                                                        |
| `leyyo.search.invalid-spec`        | Invalid index spec: \<reason>                                                                                                                                     |
| `leyyo.search.invalid-timeout`     | timeoutMs is an integer from 0 to 2147483647                                                                                                                      |
| `leyyo.search.invalid-write`       | A batch size is a whole number from 1 to 10000, not \<batchSize>                                                                                                  |
| `leyyo.search.long-index-name`     | An index name with its prefix is longer than \<maxLength> characters                                                                                              |
| `leyyo.search.missing-options`     | A search setup needs .configure(...) before .attach()                                                                                                             |
| `leyyo.search.no-compare-and-set`  | \<tech> (\<name>) cannot write a record atomically                                                                                                                |
| `leyyo.search.not-found`           | No search engine of this name                                                                                                                                     |
| `leyyo.search.not-open`            | The native client exists once the connection is open                                                                                                              |
| `leyyo.search.unknown-index`       | The index is not declared in this process; call ensureIndex or define first                                                                                       |
| `leyyo.search.unsupported-filter`  | The \<tech> engine \<name> counts no facets / The \<tech> engine \<name> counts no facets of an array field (\<name>) / The \<tech> engine \<name> has no \<what> |
| `leyyo.search.unsupported-scope`   | \<driver> (\<name>) does not run with the connection scope \<scope>                                                                                               |
| `leyyo.search.unsupported-setting` | The \<tech> engine \<name> has no \<what>                                                                                                                         |
| `leyyo.search.wrong-class`         | The search engine of this name is of another class                                                                                                                |

## Literals

| Type                    | List                         | Values                                                                                                                                                               |
| ----------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SearchConnectionScope` | `SearchConnectionScopeItems` | `process`, `request`                                                                                                                                                 |
| `SearchDirection`       | `SearchDirectionItems`       | `asc`, `desc`                                                                                                                                                        |
| `SearchFieldType`       | `SearchFieldTypeItems`       | `text`, `keyword`, `number`, `boolean`, `date`                                                                                                                       |
| `SearchFilterOp`        | `SearchFilterOpItems`        | `eq`, `not-eq`, `gt`, `gte`, `lt`, `lte`, `between`, `in`, `not-in`, `includes`, `intersects`, `not-intersects`, `null`, `not-null`, `starts`, `contains`, `matches` |
| `SearchLanguage`        | `SearchLanguageItems`        | `en`, `tr`, `de`, `fr`, `es`, `it`, `pt`, `nl`, `ru`                                                                                                                 |

<!-- lists:end -->
