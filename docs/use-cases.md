# Use cases

The reasons behind features, written down when they were decided, so the examples, the tutorials
and the getting-started guide (Phase 6 of `todo.md` in leyyo/common-mono) can tell the story behind
each API. One section per feature: the situation, what NestJS does, what Leyyo offers, what it
brings and why it is shaped this way.

## Sixteen search engines, one API (2026-11-07)

**Situation.** A shop starts its product search on PostgreSQL full-text search, moves to
Meilisearch when the catalog grows, and a customer on Azure asks for Azure AI Search. Each engine
has its own client, its own index definition, its own query language and its own idea of a page.
Every move is a rewrite of the search layer.

**In NestJS.** `@nestjs/elasticsearch` wraps the Elasticsearch client in a module: the client and
its query DSL as they are, which is the full power of Elasticsearch and the right tool when a
project lives on it. For Meilisearch, Typesense, Algolia and the others there are small community
modules or a hand-written provider per engine, each with its own API. Nothing is shared between
them.

**What Leyyo offers.** Sixteen drivers and a memory engine behind one base: indexes with typed
fields (`ensureIndex`, `define`, `hasIndex`, `dropIndex`), documents (`upsert`, `get`, `delete`,
`count`) and `search`, with the same setup chain, opened on their first call (at bootstrap when
eager) and closed at shutdown, and injected by name:

```ts
import { SearchMeili } from '@leyyo/search-meili';

const catalog = SearchMeili.create('catalog').configure({ url, apiKey, timeoutMs: 5_000 }).attach();

await catalog.ensureIndex('products', {
  fields: {
    name: { type: 'text', weight: 3 },
    brand: 'keyword',
    price: 'number',
    createdAt: 'date',
    tags: { type: 'keyword', isArray: true },
  },
  synonyms: [['sofa', 'couch']],
});
await catalog.upsert('products', [{ id: 'p1', name: 'Red shoe', price: 20, tags: ['sale'] }]);
const { items, total, facets } = await catalog.search('products', {
  query: 'red sho',
  where: [{ name: 'tags', op: 'intersects', values: ['sale', 'new'] }],
  orderBy: [{ name: 'price', direction: 'asc' }],
  facets: ['brand'],
  limit: 20,
  offset: 0,
});
```

**What it brings.**

- Elasticsearch, OpenSearch, Meilisearch, Typesense, Algolia, Azure AI Search, Solr, Manticore,
  Couchbase Search, PostgreSQL full-text search, MongoDB Atlas Search, Redis Query Engine and the
  in-process FlexSearch, Fuse.js, MiniSearch and Orama are swapped by changing one setup line.
- A prototype runs on an in-process engine with no server and moves to a server engine unchanged.
- What the base does not cover is still at hand through `native`, the engine's own client.

**Why it is shaped this way.** A thin layer over every engine, not a new search language: the base
keeps what every engine can run the same way, and each driver says what it has (`filterOps`,
`hasFacets`, `hasSynonyms`, `languages`, `hasTypoSettings`, `hasFieldWeights`). A request for a
feature the engine lacks is a developer error (`leyyo.search.unsupported-filter`,
`leyyo.search.unsupported-setting`), found in the first test, never ignored in silence.

**search-u16**

## Searches in the shape of the list filters (2026-11-07)

**Situation.** The HTTP list endpoints of the platform take `query`, `where`, `orderBy`, `limit`
and `offset` (`pag`). When a list moves to a search engine, the request has to be translated into
Elasticsearch's DSL, Meilisearch's filter string, Typesense's `filter_by`, and so on.

**In NestJS.** The translation is written by hand per engine, usually in a service that grows with
every new filter.

**What Leyyo offers.** `search` takes the list filter request as it is: the free text in `query`,
conditions in `where` (`eq`, `not-eq`, `gt` to `lte`, `between`, `in`, `not-in`, `includes`,
`intersects`, `not-intersects`, `null`, `not-null`, `starts`, `contains`, `matches`), groups with
`{ or: [...] }` and `{ and: [...] }`, `orderBy`, `limit` and `offset`. The result is `items`,
`limit`, `offset` and `total`, with `facets` and `highlights` when asked.

```ts
const result = await catalog.search('products', {
  query: 'shoe',
  where: [
    {
      or: [
        { name: 'brand', op: 'eq', values: ['corvelli'] },
        { name: 'price', op: 'lt', values: [10] },
      ],
    },
  ],
  highlight: { pre: '<b>', post: '</b>', snippetWords: 20 },
});
```

**What it brings.**

- An entity's `FilterRequest` goes to the engine without a translation layer; leyyo/entity-mono
  is the first user.
- The result carries the `limit` and `offset` the search really used, as the list contract asks.
- Highlights are marked the same way on every engine and HTML-escaped by default, so a product
  name never injects markup.

**search-u17**

## Declared indexes: the user's request is checked before the engine sees it (2026-11-07)

**Situation.** The fields and operators of a list filter come from the user. Passed on to the
engine unchecked, a filter on an unknown field returns nothing in one engine and an error in
another, and a regular expression can make an engine work hard.

**In NestJS.** `class-validator` checks the shape of the DTO; whether a field may be filtered with
an operator is checked by hand, if at all.

**What Leyyo offers.** The base keeps the fields of every index declared in the process
(`ensureIndex`, or `define` in a process that only reads) and checks every condition, sort and
facet against the field types (`pag.2.8`). A request that does not fit is `SearchRequestError`
(422, the user's mistake); a `matches` pattern written as a regular expression is
`SearchRegexRefusedError`, a too long one `SearchPatternLengthError`. A `limit` or `offset` out of
range is corrected (1 to 250, `offset + limit` at most 1000), never refused.

**What it brings.**

- A user's filter never reaches the engine unchecked.
- The check needs no extra call to the engine.
- Dates are ISO 8601 outside and epoch milliseconds inside, converted by the base, so engines
  without a date type (Meilisearch, Typesense, Algolia) filter and sort them the same way.

**search-u18**

## The same matching on every engine (2026-11-07)

**Situation.** "red sho" finds the red shoes in Meilisearch, nothing in Elasticsearch with a plain
`match` query, and everything that has "red" in another engine. Users see different results after
an engine switch.

**In NestJS.** Each engine's defaults, tuned by hand.

**What Leyyo offers.** Every driver matches a document that has every word of the query in its
`text` fields, the last word also as a prefix (search as you type); without a sort the best matches
come first. Weights per field, a language per index or field (stems and stop words), synonym groups
and typo tolerance are set in the index spec where the engine has them. A query of only
punctuation finds nothing, without asking the engine.

**What it brings.**

- The same query gives comparable results on every engine, and the shared suite checks it.
- Elasticsearch and OpenSearch send the same queries and mappings (`searchQueryDsl` of the base).

**search-u19**

## Writes that searches see (2026-11-07)

**Situation.** A user saves a product and goes back to the list; it is not there, because
Elasticsearch had not refreshed yet and Meilisearch's task was still queued.

**In NestJS.** Each engine's wait (`refresh: 'wait_for'`, waiting for a task) is added by hand,
often forgotten.

**What Leyyo offers.** `upsert` and `delete` return once the writes are visible to searches, on
every engine. A bulk load passes `{ isWaiting: false }` to skip the wait, and large calls are split
into requests of `batchSize` documents (500 by default).

**What it brings.**

- Read-after-write works by default.
- A bulk import does not pay for a refresh per batch.

**search-u20**

## Timeouts that stop the work (2026-11-07)

**Situation.** A slow search times out in the application, but the engine keeps running it, and the
retries pile up on a struggling cluster. Some engines return a partial result when shards fail, and
the page silently misses documents.

**In NestJS.** The client's own timeout, if it has one; partial results pass through.

**What Leyyo offers.** `timeoutMs` (5 minutes by default, `0` for none) limits every call with
`SearchTimeoutError`. A call that runs out of time aborts what it started: Elasticsearch,
OpenSearch, Solr, Meilisearch, Typesense and Azure close the request, MongoDB and Couchbase get the
time left. A result an engine cut (failed shards, a Redis query past its timeout) fails instead of
coming back short.

**What it brings.**

- A timeout frees the engine, not only the caller.
- A page is either complete or an error.

**search-u21**

## One set of errors for every engine (2026-11-07)

**Situation.** Every client throws its own errors: `ResponseError` of Elasticsearch,
`MeiliSearchApiError`, HTTP statuses of Typesense and Solr.

**In NestJS.** An exception filter per client.

**What Leyyo offers.** `SearchUnavailableError` (503), `SearchAuthenticationError`,
`SearchQuotaError` (429), `SearchQueryError`, `SearchTimeoutError` (504), `SearchEngineError`, and
the request errors above (422), mapped by every driver.

**What it brings.**

- One `catch` and the right HTTP status on every engine.

**search-u22**

## One connection for the database and its search (2026-11-08)

**Situation.** PostgreSQL full-text search, MongoDB Atlas Search, the Couchbase Search service and
the Redis Query Engine run on servers the application already connects to.

**In NestJS.** The search code opens a second client to the same server, or reaches into the ORM's
connection by hand.

**What Leyyo offers.** `SearchPostgres`, `SearchMongo`, `SearchCouchbase` and `SearchRedis` build
on `@leyyo/sql-postgres`, `@leyyo/document-mongodb`, `@leyyo/document-couchbase` and
`@leyyo/cache-redis`, fall back to their config keys and share an attached connection with the same
parameters when they open; the root keys `SQL_POSTGRES_EAGER`, `DOCUMENT_MONGODB_EAGER`, `DOCUMENT_COUCHBASE_EAGER` and `CACHE_REDIS_EAGER` fall back into the search engine too.

**What it brings.**

- One pool per server, and no second set of config keys.
- Naming the default `connectionScope: 'process'` on one side still shares the connection.

**search-u23** search-t154

## A shared suite every driver passes, and a memory engine for tests (2026-11-07)

**Situation.** Sixteen drivers drift: how a missing field meets `not-in`, how a sort breaks ties,
whether pages are stable.

**In NestJS.** No contract between search modules; tests mock the client or start a server.

**What Leyyo offers.** `searchSuite(file, { attach, settleMs?, gaps? })` of
`@leyyo/search-testing` checks indexes, documents, searches, every operator on every type, sorts,
errors and the connection on every driver. A driver lists the tests it cannot pass in `gaps`, with
the reason. `SearchMemory` is the reference engine and runs the suite itself.

```ts
import { searchSuite } from '@leyyo/search-testing';

searchSuite(2, { attach: (name) => SearchMeili.create(name).configure(server).attach() });
```

**What it brings.**

- A service's tests run on `SearchMemory` with no container, under the same checks.
- Differences that cannot be closed are written down with their reason, not found in production.
- Pages are stable on every engine: `id` is always the last sort key.

**Status.** The Algolia (todo [1]) and Azure AI Search (todo [2]) drivers are built but have not run
the suite on a real account yet (`acc`). One test fails on a real Atlas cluster (todo [13], `acc`).

**search-u24**

## Health checks, metrics and hooks per engine (2026-11-08, 2026-11-16)

**Situation.** Operations want each engine on the health page and its latency in Prometheus.

**In NestJS.** `@nestjs/terminus` 12.2.1 has no indicator for Elasticsearch or another search
engine, so a team writes a custom indicator per engine, and counters per engine.

**What Leyyo offers.** A non-critical health check `search-<name>` per engine (`UP` and idle until
the engine opens, so readiness never waits for an engine not yet used) and the operation
metrics (`search_operations_total`, ...) through `metricFactory` of `@leyyo/core`, measured in the
base; `searches.hook(...)` for `search.opened` / `search.closed`, with the secrets of the config as
HMAC digests.

**What it brings.**

- Every driver is measured and reported the same way with no code of its own.

**search-u25**

## Migrations of a search engine, one pod at a time or one job (2026-11-20)

**Situation.** Velo's catalog search gets a `brand` facet: a new index with the field, the
products copied into it and the alias switched. Three pods start at once after the deploy.

**In NestJS.** There is no migration tool for search indexes; teams write a script per change and
run it by hand or in CI, with no history of what ran where.

**What Leyyo offers.** `@leyyo/search-migrate`, on the engine of the other areas: steps in code by
version, once each, with a history in the engine. Where the engine can write a document
conditionally (Elasticsearch, OpenSearch, Solr, MongoDB, Couchbase, Redis, PostgreSQL) the history
is a record and `migrateLock` of `@leyyo/lock` keeps the pods apart (a lease record until
2026-12-02); where it cannot (Meilisearch, Typesense, Algolia, Azure AI Search,
Manticore) the migrations run only as a task of a deploy job, and a start that asks for them
fails as a developer error.

```ts
searchMigrations.define({ connection: 'main', version: 2, name: 'products-with-brand', up });
// leyyo migrate search --elastic   or   SEARCH_MIGRATE_ON_START=true
```

**What it brings.**

- A reindex runs once per deploy, recorded beside the indexes.
- An engine that cannot lock says so instead of running a step twice.
- A pod that does not run them reads the history at start without the lock and warns when it
  holds a step the code lacks (a pod of an older image on a newer schema; 2026-12-18,
  `SEARCH_MIGRATE_SHOULD_CHECK`).

**Why it is shaped this way.** A lease kept in another data source would tie the search engine to
a SQL or Redis connection the application may not have; one process of a deploy job is the plain
way to run once where the engine cannot help.

**search-u26** search-t367, search-t370, search-t376, search-t421

## Search engines that open on their first call (2026-11-27)

**Situation.** One image runs web pods and worker pods. Only the workers index and search
Elasticsearch; the web pods import the same modules but never touch search. An engine opened at
start would make every web pod load the Elasticsearch client and connect, and a wrong secret would
stop pods that never search.

**In NestJS.** `ElasticsearchModule.register(...)` creates its client when the module is
instantiated, so every pod that imports the module loads the library and holds a client; deferring
it means a provider of its own with a lazy getter, and the library is loaded by the import anyway.

**What Leyyo offers.** An engine opens on its first call: the driver loads its library with
`await import(...)` then, and concurrent first calls share one open. The config is still read and
checked at start. `eager` (`.configure({ eager: true })`, `SEARCH_{DRIVER}_EAGER`) opens an engine
at bootstrap; `SEARCH_EAGER` decides for every engine of the process, either way. `SearchMemory`
is eager by default; the in-process drivers (FlexSearch, Fuse.js, Orama, MiniSearch) are lazy like
the others. An engine attached later than the start of `SearchHost` (inside a bootstrap or a ready
hook of the application, or while it runs) joins the same way, nothing to declare: its config is
checked, its first call opens it, an eager one opens at once, and it closes at shutdown
(2026-12-23, search-t422 … search-t429). With `@leyyo/search-migrate` its migrations and seeds of
the start follow it: an engine attached inside a bootstrap hook has them before the ready stage,
one attached inside a ready hook before the application runs, the migrations always first and a
failing step stopping the start; an engine attached while the application runs is migrated by the
application itself, `searchMigrate.migrate(['--elastic', name])` (2026-12-23, search-t434 …
search-t436). It is told once per engine that the steps of the start did not run for it, with
the call as the fix (the developer warning `leyyo.search.migrate.late.source`, 2026-12-23,
sql-t462 of the sql block).

```ts
import { SEARCH_ELASTIC_CONFIG, SearchElastic } from '@leyyo/search-elastic'; // loads no library
import { elasticsearch } from '@leyyo/search-elastic/sdk'; // the library, only where needed

SearchElastic.create('catalog').configure(SEARCH_ELASTIC_CONFIG).attach(); // opens on a search
// SEARCH_EAGER=true   in a deployment that wants a wrong secret to stop the start
```

**What it brings.**

- Web pods that never touch search never load the SDK nor connect; their start is shorter.
- Readiness does not wait for an engine not yet used: its health check is `UP` and idle.
- `SEARCH_EAGER=true` fails fast on a wrong secret or an unreachable server, where that matters
  more than a fast start.
- A wrong config is still a failed start, opened or not.
- The records of an engine in the process (a migration's history) open it on their first
  use and are measured, as on an engine with a server.
- `connectionScope` (`process`, `request`) is in the options already, so a driver that opens a
  client per request on an edge runtime comes later without changing the API; the open on the
  first call stays as it is.

**search-u368** search-t364, search-t365, search-t366, test-t150, test-t158, search-t371, search-t377

**search-d380** search-t378 — `connectionScope: 'request'` on a driver that runs `process` only:
refused at attach, or at start when the options come from a config, never ignored.

**search-e381** search-t379 — A driver that lists `request` in its `connectionScopes` runs per
request, and an engine of that scope still opens on its first call.

**search-d382** search-t379 — `eager` with `connectionScope: 'request'`: refused
(`leyyo.search.eager-request`), the option at attach, or `SEARCH_EAGER=true` at start; never
ignored.

## At parity with NestJS

- **The engine's own client.** `native` gives the library's client, as `@nestjs/elasticsearch`
  gives `ElasticsearchService`.
- **Several named engines.** Done in Nest with one module registration each; here by
  `create(name)` and `@InjectSearch(name)`.

**search-u27**
