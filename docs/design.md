# leyyo/search-mono design

Status: written 2026-11-07 with the base and seven drivers; 16 drivers now (the folders of
`workspaces/` but `base`, `testing` and `migrate`). The decisions are in section 8; what is left is
in `docs/todo.md` of leyyo/common-mono.

## 1. Goal and scope

Named connections to search engines, set up the same way for every engine and handed to the
application through DI. It follows the shape of leyyo/sql-mono and leyyo/vector-mono and is a thin
layer:

- one setup chain per engine, with the same Leyyo options for all of them,
- named engines, opened on their first call (at bootstrap when eager) and closed at shutdown,
- indexes with typed fields (`ensureIndex`, `define`, `dropIndex`, `hasIndex`), documents
  (`upsert`, `get`, `delete`, `count`) and searches (`search`) in the shape of the leyyo list
  filters (`pag`: `query`, `where`, `orderBy`, `limit`, `offset`), the driver's own client
  (`native`) for everything else,
- one set of error classes, mapped from every driver.

The first user is leyyo/entity-mono: its `FilterRequest.query` and the lookup search go through an
index, then the store by id (see `docs/todo.md` of leyyo/common-mono, "Search").

Out of scope, for good or for now:

- **Vectors and hybrid search.** leyyo/vector-mono.
- **Environment variables.** The application passes the options.

Came later, once thought out of scope: facets (`facets` of a search, counts per value over every
match), highlights (`highlight`, the words of the query marked in the page), synonyms, the
language of a `text` field (stems and stop words), typo tolerance and the weight of a field
(`ensureIndex`), and the metrics `search_operations_total` and
`search_operation_duration_seconds`.

## 2. Not providers

Search engines are remote systems (`prv.6.1`): several of a kind, each owning connections. The
in-process ones (FlexSearch, Fuse.js, the memory engine) take the same shape, like the in-process
vector stores.

| sql-mono     | search-mono     | Role                                                                                                |
| ------------ | --------------- | --------------------------------------------------------------------------------------------------- |
| `SqlBase`    | `SearchBase`    | abstract base of an engine; drivers extend it                                                       |
| `SqlSetup`   | `SearchSetup`   | the setup chain, ending with `.attach()`                                                            |
| `sqls`       | `searches`      | the pool of attached engines, by name (`prv.6.4`)                                                   |
| `SqlHost`    | `SearchHost`    | joins the lifecycle: checks the config and opens the eager engines at bootstrap, closes at shutdown |
| `@InjectSql` | `@InjectSearch` | lazy accessor over the pool                                                                         |

## 3. Packages

| Folder                 | Package                   | Library                          | Runs                |
| ---------------------- | ------------------------- | -------------------------------- | ------------------- |
| `workspaces/base`      | `@leyyo/search`           | none; `SearchMemory`             | in process          |
| `workspaces/elastic`   | `@leyyo/search-elastic`   | `@elastic/elasticsearch`         | server, HTTP        |
| `workspaces/open`      | `@leyyo/search-open`      | `@opensearch-project/opensearch` | server, HTTP; AWS   |
| `workspaces/meili`     | `@leyyo/search-meili`     | `meilisearch`                    | server, HTTP; cloud |
| `workspaces/typesense` | `@leyyo/search-typesense` | `typesense`                      | server, HTTP; cloud |
| `workspaces/flex`      | `@leyyo/search-flex`      | `flexsearch`                     | in process          |
| `workspaces/fuse`      | `@leyyo/search-fuse`      | `fuse.js`                        | in process          |
| `workspaces/algolia`   | `@leyyo/search-algolia`   | `algoliasearch`                  | cloud               |

## 4. The API

```ts
SearchMeili.create().configure(SEARCH_MEILI_CONFIG).attach(); // SEARCH_MEILI_*
const catalog = SearchMeili.create('catalog')
  .configure({ url, apiKey, timeoutMs: 5_000 }) // or SEARCH_MEILI_CONFIG: SEARCH_MEILI_CATALOG_*
  .attach();

await catalog.ensureIndex('products', {
  fields: {
    name: 'text',
    brand: 'keyword',
    price: 'number',
    isActive: 'boolean',
    createdAt: 'date',
    tags: { type: 'keyword', isArray: true },
  },
});
await catalog.upsert('products', [{ id: 'p1', name: 'Red shoe', price: 20, tags: ['sale'] }]);
const { items, total } = await catalog.search('products', {
  query: 'red sho',
  where: [{ name: 'tags', op: 'intersects', values: ['sale', 'new'] }],
  orderBy: [{ name: 'price', direction: 'asc' }],
  limit: 20,
  offset: 0,
});
```

- **Names.** Engine names are kebab-case; index names snake_case, 3 to 63 characters, so they fit
  every engine; field names a letter followed by letters, digits or `_`, never `id`.
- **Ids** are 1 to 200 letters, digits, `-` or `_`: Meilisearch takes no other characters, and an
  id that every engine takes as it is needs no encoding.
- **Fields.** `text` (searched by the query), `keyword`, `number`, `boolean`, `date`; `text`,
  `keyword` and `number` fields may be arrays. `id` is always there, a keyword. Fields a document
  has that the index does not declare are kept and given back, never searched, filtered or sorted.
  `null` and `undefined` values are left out.
- **Dates** are ISO 8601 times outside and epoch milliseconds inside: the base converts both ways,
  so engines without a date type (Meilisearch, Typesense, Algolia) filter and sort them as numbers
  and every driver gets the same values. A time with an offset comes back in UTC.
- **Declared indexes.** The base keeps the fields of every index declared in the process
  (`ensureIndex`, `define`); a call on an index not declared is a `DeveloperError`. This is what
  lets it check documents, conditions and sorts against the field types (`pag.2.8`) and convert
  dates, with no extra call to the engine.
- **The query** matches a document that has every word of it in its `text` fields, the last word
  also as a prefix (search as you type). Typo tolerance, stemming and language rules are the
  engine's own; the memory engine has none. Without a sort, the best matches come first.
- **Conditions** use the names of the list filters: `eq`, `not-eq`, `in`, `not-in` on keywords;
  these and `gt`, `gte`, `lt`, `lte`, `between` on numbers and dates; `eq`, `not-eq` on booleans;
  `includes`, `intersects`, `not-intersects` on arrays; `eq`, `not-eq`, `in`, `not-in` on `id`.
  They are joined with AND, and grouped with `{ or: [...] }` / `{ and: [...] }` (`SearchGroup`),
  nested as deep as needed. A document without the field meets the negations in some engines and
  not in others.
- **Sorts** take keyword, number and date fields and `id`; `id` is always the last key, so pages
  are stable. A search without a query and a sort is sorted by `id`.
- **Pages.** `limit` is 1 to 250 (Typesense's page size), 20 by default; `offset + limit` is at
  most 1000 (the default window of Meilisearch and Algolia). Deeper reads go through `native`.
- **Writes** wait until the engine shows them to searches (Meilisearch and Algolia tasks,
  Elasticsearch's refresh), so a read after a write sees it. A bulk load skips the wait with
  `isWaiting: false` and sets the size of its requests with `batchSize` (500 by default).
- **Timeout.** `timeoutMs` limits every call (`SearchTimeoutError`, the connection stays up) and
  the open (`SearchUnavailableError`); 5 minutes by default (`dsr.10.3`), `0` for none, an
  integer up to 2^31-1 (else `leyyo.search.invalid-timeout`). A call that runs out of its time
  aborts the work it started: the driver gets `callSignal` (Elasticsearch, OpenSearch, Solr,
  Meilisearch, Typesense and Azure close the request; Elasticsearch and OpenSearch cancel the
  search task of a closed connection) and `callTimeLeftMs` (MongoDB `maxTimeMS`, the Couchbase
  Search timeout), and the waits for an index (MongoDB, Couchbase) stop. A result an engine cut
  (failed or timed-out shards of Elasticsearch and OpenSearch, a Redis query past its
  `search-timeout`) fails instead of coming back short. The Redis
  driver reads the current node-redis client of its `CacheRedis` on every call (`clientOf`), since
  `@leyyo/cache-redis` replaces the client of a connection whose command ran out of time.

## 5. Errors

| Class                       | Base                        | When                                                                 |
| --------------------------- | --------------------------- | -------------------------------------------------------------------- |
| `SearchUnavailableError`    | `ServiceUnavailableError`   | not reachable, connection lost, not open, 502, 503                   |
| `SearchAuthenticationError` | `BaseError`                 | credentials refused (401, 403)                                       |
| `SearchQuotaError`          | `TooManyRequestsError`      | a rate limit or quota (429)                                          |
| `SearchQueryError`          | `BaseError`                 | an index the engine does not have, a field it cannot change          |
| `SearchTimeoutError`        | `GatewayTimeoutError`       | a call past `timeoutMs` or the engine's limit (408, 504)             |
| `SearchEngineError`         | `BaseError`                 | anything else, other 5xx answers of the engine                       |
| `SearchRequestError`        | `UnprocessableContentError` | a condition, sort or facet of the caller that does not fit the index |
| `SearchPatternLengthError`  | `UnprocessableContentError` | a `matches` pattern longer than the limit                            |
| `SearchRegexRefusedError`   | `UnprocessableContentError` | a regular expression where the engine takes none                     |

Mistakes of the code (a wrong name, a document that does not fit the index, an index not
declared) are `DeveloperError`s with keys `leyyo.search.*`, thrown before the engine is called. A
search request comes from the user, so a condition, a sort or a facet that does not fit the index
is `SearchRequestError` (422), and a `limit` or an `offset` outside the window is corrected to the
nearest allowed value (`pag.2.7`), which the result gives back.

## 6. The suite

`searchSuite(file, { attach, settleMs?, gaps? })` of `@leyyo/search-testing` runs on the memory
engine and on every driver: indexes (made, again, dropped, a field added), documents (written,
read in the order of the ids, replaced, deleted, undeclared fields kept), searches (every
document, pages, words, every word, prefixes, nothing, a query with a sort and with a filter),
every operator on every type, sorts on several keys, errors and the connection. A driver passes
the tests it cannot pass in `gaps`, with the reason.

## 7. Drivers

Each driver's README has its mapping. What differs between them:

| Driver    | Text matching                                                                | Notes                                                                                                                                                                                            |
| --------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| memory    | every word as the start of a word; no typos                                  | the reference of the suite                                                                                                                                                                       |
| elastic   | `multi_match` per word (`cross_fields`, the last `bool_prefix`), AND         | `dynamic: false`; writes with `refresh: 'wait_for'` (up to the refresh interval each); one existence check per upsert, so a write never makes an index                                           |
| open      | as elastic                                                                   | the same query and mapping (`searchQueryDsl` of the base) on OpenSearch 3's client; indexes keep the default of one replica (yellow on a single node); AWS through the client's SigV4 signer     |
| meili     | Meilisearch's, `matchingStrategy: 'all'`; typo tolerance                     | `sort` first among the ranking rules; the total capped by `maxTotalHits` (1000); one existence check per upsert                                                                                  |
| typesense | `drop_tokens_threshold: 0`, `prefix: true`; typo tolerance                   | a sortable copy of the id in `_id`; at most 3 sort keys with `id` (more is `SearchQueryError`); a slow server needs a longer `connectionTimeoutSeconds`                                          |
| flex      | FlexSearch, `tokenize: 'forward'`: every word as a prefix, AND; no typos     | in process; filters, sorts and pages with `searchMatcher`                                                                                                                                        |
| fuse      | Fuse.js token search, every word, `threshold: 0.2`: fuzzy, also inside words | in process; `threshold: 0` for exact words and their parts                                                                                                                                       |
| algolia   | `queryType: 'prefixLast'`, `removeWordsIfNoResults: 'none'`                  | not run against an account yet; a search with a sort (every one without a query) sorts the first 1000 matches in process; a write makes a missing index; the key needs the right to list indexes |

A document without the field meets the negations (`not-eq`, `not-in`, `not-intersects`) in every
driver written so far.

## 8. Decisions

1. **Not providers** (`prv.6.1`), like the other remote systems; the pool is `searches`.
2. **The shape of the list filters** (`pag.2.5`), so an entity's `FilterRequest` goes through as
   it is: `query`, `where` with `name` / `op` / `values`, `orderBy` with `name` / `direction`.
3. **Indexes are declared in the process**, and the base keeps their fields; `define` for a process
   that only reads.
4. **Dates as epoch milliseconds in every engine**, converted by the base.
5. **Ids restricted** to what every engine takes as it is.
6. **Writes wait** for the engine, so reads see them; `isWaiting: false` skips it for a bulk load.
   A write waits for its documents as it wrote them or as a later write did, never for a state
   another writer has replaced (search-t461).
7. **Every word must match**, the last as a prefix, in every driver.
8. **A window of 1000** for `offset + limit` and a page of at most 250.
9. **A subset of the list operators** that every engine can run; the rest is in `todo.md`.
10. **The package names of `workspaces.md`** (`search-open` for OpenSearch, `search-meili`,
    `search-flex`, `search-fuse`); the classes follow `dsr.2.2` since 2026-11-08 (`SearchOpen`,
    `SearchMeili`, `SEARCH_OPEN_*`).
11. **The dsr rule** (2026-11-08). `SearchBase`, `Search{Driver}` with one `.configure(...)` and
    `.native(...)`, on-demand configs `SEARCH_{DRIVER}_*`, `main` as the default name,
    `SearchMemory`. The drivers on other repos (couchbase on `@leyyo/document-couchbase`, postgres
    on `@leyyo/sql-postgres`, mongo on `@leyyo/document-mongodb`, redis on `@leyyo/cache-redis`)
    fall back to the roots' keys and share an attached root connection with the same parameters,
    `.native(...)` included (`dsr.5.5`).
12. **Hooks** (2026-11-08, `docs/hooks.md` of leyyo/common-mono). `searches.hook(...)` takes a hook
    of the area (`opened`, `closed`) or a transport (`search.opened`, `search.closed`); the base
    sends `opened` after a successful `connect()` and `closed` from `close()`, through
    `sourceHookTool` of `@leyyo/core`, so every driver has them. Secrets of the driver's config go
    out as HMAC digests; nothing is built without a hook; a hook never fails the work. The drivers
    on other repos give `shareOf` the root's area; a shared root connection goes out as
    `sharedWith`.
13. **Records and migrations** (2026-11-20). `getRecord` / `setRecordIf` write a small keyed text
    atomically where the engine can (a version, a CAS, a duplicate key, one script; the memory of
    the connection for the engines in the process); `hasRecords` says so. `@leyyo/search-migrate`
    keeps its history in them (and its lease, until the lock moved to `@leyyo/lock` on 2026-12-02). Meilisearch, Typesense, Algolia, Azure AI Search and
    Manticore have none: their migrations run only from a task of a deploy job (the user's choice
    over refusing them or a lease in another data source), with the history a document of
    `leyyo_migrations`. A record call goes through the engine like any other call (2026-11-27):
    on an engine in the process too it opens an engine left for its first call, fails at once on a
    down optional one and is measured, so the history read of a seed run opens the engine it seeds,
    as on an engine that keeps its records on a server.
14. **Prefixed names on shared databases** (2026-11-26). MongoDB, Couchbase and PostgreSQL keep an
    index in a collection or a table of a database the application may use for its entities, so
    they name it after the index behind a sealed `prefix` (`search_` by default, `''` for none;
    `prefixedName` of the base checks it), like the `keyPrefix` of Redis; the records' store gets
    the prefix too. A collection or a table the engine did not make is never taken for an index,
    nor dropped: PostgreSQL needs the comment of its table, MongoDB the search index `search` (and
    makes an index only of an empty collection), Couchbase the `leyyo_words` analyzer and the type
    mapping of its collection. Names that the prefix makes longer than PostgreSQL's 63 characters
    are `leyyo.search.long-index-name`.
15. **Words are folded the same way** (2026-11-26). `searchMatcher.fold` composes a word (NFC),
    lowercases it and turns the Turkish `İ` (lowercase: `i` and a combining dot) into `i`, so
    `İzmir`, `IZMIR` and `izmir` are one word; words keep their combining marks instead of
    splitting at them. The dotless `ı` stays a letter of its own (`ısparta` is not `isparta`), and
    `I` lowercases to `i` whatever the language: a Turkish-only rule would need the language of
    every field. The highlighter and the synonym groups use the same folding; the engines that
    analyze the text themselves keep their own analyzers.
16. **An engine attached after `SearchHost.connect` ran** (decided 2026-12-23, record-39, the agent's own
    decision, the same design as `SqlHost` of sql-mono and `RecordStoreHost` of record-mono): the
    host opens what is attached late, instead of the application declaring `before: [SearchHost]` on
    its hook (which works, and stays allowed). Before, such an engine was never registered with
    `connections`, had no health check, was never opened when eager, and its first call failed as
    unavailable. The pool tells the host of every attach through the pool's own watch,
    `searches.$leyyo.watch` (`createAttachWatch` of `@leyyo/core` 2.0.269; since 2026-12-23 it replaces
    the package's own copy of the watch, the host's list of late starts and its "still starting"
    flag, with no change of behaviour; the host watches from the moment it took its
    list until its shutdown hook). The host registers it with `connections` in the attach itself,
    so its first call opens it (`ensureOpen`, one shared open) whichever hook uses it first, and
    gives it its health check; reading its config and `connections.start` (the open of an eager one)
    run in the background. `SearchHost.connectLate`, a hook of `ready` and of `verify` (after every
    ready hook), waits for them and throws the first failure, so a wrong config or an eager required
    one that cannot open fails the start with its own error, never silently. After `verify` nothing
    waits: the failure is logged as an error (`a search engine attached after the start failed`) and the call fails with it; the next one
    tries again. The shutdown hook closes everything attached, late ones included, and ends the
    watch: one attached after it is not opened. Not covered: a host that is itself first loaded
    inside a hook (a plain `import()` with no static import of `@leyyo/search` anywhere) has no
    bootstrap hook in that start, so nothing watches. The helper shared by the hosts in
    `@leyyo/core` is still open (record-39 of leyyo/common-mono).
    A engine attached while the application runs is warned of (decided 2026-12-23 by proposal, by
    the session that works the todo, not by the user yet; record-39, its first sub-item; the same in
    the three migrate hosts). It still gets no steps by itself, as decided before; what changed is
    that it is no longer silent: `createStartRuns` of `@leyyo/migrate` (called by
    `SearchMigrateHost.migrate`, not in a task) observes the pool's watch (`observe` of
    `AttachWatch`, `@leyyo/core` 2.0.270: told after `SearchHost` took the engine, cannot
    refuse or break the attach), and once `SearchMigrateHost.finish` ran the last pass,
    an attach logs the developer warning `leyyo.search.migrate.late.source` (`skipped`, `hint`,
    `fix`), once per name. Not a warning when neither `SEARCH_MIGRATE_ON_START` nor
    `SEARCH_SEED_ON_START` is on: the check of the history alone (`SEARCH_MIGRATE_SHOULD_CHECK`, on
    by default) would make every application that attaches at runtime warn, for a step that only
    warns itself. No counts of pending steps: they need the history, so an open engine, and the
    warning opens nothing. `SearchHost`'s `unwatch()` at shutdown ends the observer, so nothing is
    said after the stop. The floor of `@leyyo/core` in the migrate package is 2.0.270 for it. Test id sql-t462 is of the sql block: one run of ids (sql-t457 … sql-t462) was reserved
    for the tests of this work in every repository.
    An engine attached after `SearchMigrateHost.migrate` ran (decided by proposal 2026-12-23, by
    the session that works the todo, not by the user yet; record-39; the same in
    `@leyyo/sql-migrate` and `@leyyo/document-migrate`). Before, it got no migrations in that
    start, and when it was attached inside a bootstrap hook it still got its seeds (the seed hook
    runs last and reads `searches.list()`), on an engine that was never migrated. Now
    `createStartRuns` of `@leyyo/migrate` (a class of this repository until 2026-12-24) remembers
    which engines had their pass and runs the rest in the next one, migrations always before seeds:
    `SearchSeedHost.seed` (end of bootstrap) first opens and migrates (or checks) what was attached since, so everything
    attached inside a bootstrap hook is migrated and seeded before the ready stage;
    `SearchMigrateHost.finish` (`@OnVerify`) does the same for
    what a ready hook attached, before the application counts as running. A failing step or a
    required engine that cannot open stops the start in each of them, as at bootstrap; a late
    optional engine that is down waits for its return like one attached in time. The host needs
    no watch: it compares `searches.list()` with what it ran. Chosen over refusing a late engine
    by a developer error: attaching inside a hook is an allowed setup since `SearchHost` opens
    it, and a refusal would make importing the migrate package forbid it. While the application
    runs nothing runs by itself: a change of the indexes in a serving process has no start to
    fail and nobody waiting for it, so its failure could only be logged while calls already use
    the engine; the application that attaches at runtime calls
    `searchMigrate.migrate(['--<tech>', name])` and `searchMigrate.seed(...)` itself and handles
    the error.
    The steps of the start run through `createStartRuns` of `@leyyo/migrate` 2.0.32, like those of
    the other areas (2026-12-24): it took over what only search had, an optional engine that is
    down (its steps run on its return). What stays in `workspaces/migrate/src/host.ts` is the open
    of every attached engine before a pass that migrates (`SearchStartOpener`), also of one without
    steps, and the name `engine` in the params of the warning. The migrations and seeds of an
    engine attached inside a ready hook run in one `@OnVerify` hook, `SearchMigrateHost.finish`.
    The logs of an optional engine that is down come from `leyyo.migrate.StartRuns` now, with
    `area` and `connection` instead of `engine` (search-t383, search-t384, search-t434 to
    search-t437).
17. **Two real-server failures of the first recording run** (2026-12-23, search-430, the agent's
    own decisions). Both were races of the driver with a server that answers before its own
    background work is done, not version differences of an index definition or a query syntax.
    - Couchbase: the Search service refuses a search index on a collection made a moment ago
      (`collection ... doesn't belong to scope`) with a 400, which the SDK (4.8.0) raises as
      `InvalidArgumentError`; the driver looked for the body of the answer only in an
      `InternalServerFailureError` (a 500), so it did not try again and the call failed as
      `SearchQueryError`. The body is now read from any error of the SDK that carries one
      (`response_body` / `http_response_body`), whatever its class; the index definition is
      unchanged and Couchbase 8.0.3 takes it as it is, so the stated minimum (7.6) stays
      (search-t431).
    - Redis: `FT.CREATE` and `FT.ALTER ... SCHEMA ADD` answer before the engine has scanned the
      keys of the database for the index. While that scan runs, a search can answer nothing for a
      document that is indexed (written after the index was made), without a warning: on Redis
      8.10.3 with 30 to 3000 other keys in the database, 3 to 70 of 100 searches right after
      create and write were empty, exact words, prefixes and fuzzy terms alike; with no other keys
      none were. The fuzzy syntax (`%word%`, `%%word%%`, dialect 2) works on Redis 8 as on Redis
      Stack. `ensureIndex` now waits until `indexing` of `FT.INFO` is `0` (asked every 5 ms),
      inside the call's `timeoutMs`; when that ends first it is `SearchTimeoutError`
      (`reason: 'not-ready'`), like the Couchbase driver's wait for its Search service, and the
      index exists. The cost: on a database with many keys the first `ensureIndex` of an index
      takes as long as the scan (about 5 s per 300 000 keys on the test container). Rejected:
      returning at once and retrying empty searches (an empty answer cannot be told from a true
      one) (search-t432, search-t433).
18. **Only what an engine made is an index** (2026-12-25). On a database shared with the application
    `hasIndex`, `ensureIndex` and `dropIndex` recognize their own: the comment of the table
    (PostgreSQL), the columns (Manticore), the mapping of the stamp (MongoDB), the analyzer and the
    type mapping (Couchbase), the key type and prefix (Redis). Anything else of the name is refused
    with `not-a-search-index` and never dropped. Elasticsearch, OpenSearch, Solr and the hosted
    engines hold search indexes only: there an index goes by its name.
    Couchbase needs two steps for an index, and removes the search index of a dropped collection
    itself, so an index can be without one for a moment: the driver marks the new collection with a
    document until its search index is there, and leaves it out of every search (search-t480).
    Rejected: replacing the old search index in place (the server answers `index missing for update`).
19. **Exact keywords by digests** (2026-12-25): Typesense and Meilisearch fold what a filter compares,
    so both keep digests beside the values (`searchExact`). A pod of an older version writes none:
    every `ensureIndex` asks for one such document (Meilisearch `NOT EXISTS`; Typesense has no such
    filter, so each document lists its digests in `_k_`) and fills them; a fill that never ends clean
    is not marked as done.
20. **A language that cannot change is a warning** (2026-12-25), never an error: the index works with
    the language it was made with (Elasticsearch, OpenSearch, Solr, Azure, Redis, Manticore).
21. **A history of migrations per application and connection** (2026-12-25), so two applications on one
    engine both run their version 1.
