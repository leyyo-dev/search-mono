# Contributing

Leyyo monorepo of search engines (the leyyo `mon` rules). The base package `@leyyo/search` lives
in `workspaces/base`; every driver is `@leyyo/search-{role}` in `workspaces/{role}`. The root
`workspaces` field lists them in build order. The design and its decisions are in
`docs/design.md`, the later phases in `docs/todo.md` of leyyo/common-mono; `workspaces.md` lists the packages planned.
The developer tools (version, commit, publish, banner) come from the global leyyo CLI
(`npm i -g @leyyo/cli-runner`); nothing a CI runs needs it.

## Dependencies

- `@leyyo/core` comes from the registry (leyyo/common-mono publishes it). It is a peer dependency
  of every package, and a dev dependency for its own tests.
- `@leyyo/search` is a peer dependency of every driver, linked with `"*"` as a dev dependency.
- The library of a driver is installed by that driver only. A driver loads it when the engine
  opens (`await import(...)`, types with `import type`; `manticoresearch` through its loader), so
  importing the driver loads no library, and re-exports it only from its `/sdk` entry
  (`@leyyo/search-elastic/sdk`: `elasticsearch`, `opensearch`, `meilisearch`, `typesense`,
  `FlexSearch`, `Fuse`, `algolia`, `manticoresearch`, `orama`, `MiniSearch`, `azure`), never from
  its main entry. An error mapping of a library error (`errorClassOf`) works once the engine
  opened; before that no error is one of the library's.
- The drivers on a database of another leyyo area take its connection as a peer dependency and
  never install the library themselves: Couchbase on `@leyyo/document-couchbase`, PostgreSQL on
  `@leyyo/sql-postgres`, MongoDB on `@leyyo/document-mongodb`, Redis on `@leyyo/cache-redis` (a
  Redis kept for search, never the cache one). Solr talks HTTP through `HttpClient` of
  `@leyyo/http`.
- `manticoresearch` ships no types and is loaded with `createRequire`, which knip cannot follow;
  `knip.json` ignores it in `workspaces/manticore`.
- No package reads environment variables; the application passes the options.
- There is no `search-contracts` and no `search-types`.
- Inside this repository packages resolve to their source through the `@leyyo/search-mono`
  condition (tsconfig `customConditions`, Vitest `resolve.conditions`), in builds to `dist/`.

## Code

The code rules of leyyo/common-mono's `CONTRIBUTING.md` apply here as they are: English, JSDoc on
every export, `.ts` extensions in relative imports, `import type`, full strictness, no `any`,
standard TC39 decorators, `@leyyo/core` imported first.

- Search engines are data sources (the leyyo `dsr` rule), not providers (`prv.6.1`): a driver
  `Search{Driver}` extends `SearchBase`, its setup `SearchSetup` (`.configure(...)`,
  `.native(...)`, `.attach()`); its config `Search{Driver}Config` (`SEARCH_{DRIVER}_*`) is on
  demand. `.attach()` adds the engine to the pool (`searches.get(name)`, `main` by default,
  `@InjectSearch`), and `SearchHost` reads every config at start, opens the eager engines then
  (`eager`, `SEARCH_{DRIVER}_EAGER`, `SEARCH_EAGER` which wins; `SearchMemory` by default,
  `static defaultEager`) and leaves the others for their first call (`connection.ensureOpen()` in
  the base's call path; `static direction` is `outbound`, `dsr.3.8`); it closes them with the
  lifecycle. `SEARCH_MIGRATE_ON_START` opens every engine at start before it migrates. A driver reads its
  options when it opens, never in its constructor.
- The fields of a config that name, reach or authenticate the engine, or shape what it keeps
  (nodes, url, endpoint, app id, user, password, keys, token, schema, key prefix, an in-process
  index's tokenizer or language) are `@Sealed()` (`dsr.9.1`); the tuning ones (timeouts, the match
  settings of a search) are not. Each driver's config test checks which.
- The drivers on another repo's driver (`dsr.5`: couchbase, postgres, mongo, redis) fork the root's
  config with a fallback to its keys (secrets excepted) and share an attached root connection with
  the same parameters (`SearchBase.shareOf`), else open their own and close it.
- The base checks every argument before a driver sees it and hands it documents and conditions
  with dates as epoch milliseconds; a driver implements the protected methods (`makeIndex`,
  `updateIndex`, `upsertDocuments`, `searchDocuments`, ...), gives documents back exactly as it got
  them, and maps the errors of its library to the error classes of `@leyyo/search` in
  `errorClassOf`.
- The in-process drivers keep their documents in a map and filter, sort and page them with
  `searchMatcher`; their library only matches the text.
- Elasticsearch and OpenSearch share their query DSL: `searchQueryDsl` of the base turns a search
  into the query, the sort and the facet aggregations, and an index shape into the mapping, as
  plain JSON; each driver only casts it to its client's types and makes the calls.
- `SearchHost` registers a non-critical health check per engine (`search-<name>`, running
  `ping()`) with `healthChecks` of `@leyyo/core`, and `searchMetrics` creates its metrics through
  `metricFactory` at their first use; `@leyyo/app-infra` plugs into both when the application
  imports it. The package never depends on it or loads it. Tests read them from
  `testTool.infra()` of `@leyyo/core/testing` (`infra: true` in the contract suite).
- The base sends the hooks of `searches.hook(...)` (`docs/hooks.md` of leyyo/common-mono):
  `connect()` calls `sourceHookTool.opened` after a successful open and `close()` calls
  `sourceHookTool.closed`, with the settings and the `.native(...)` the base keeps; drivers, the
  memory one included, only forward a connection's own hooks (below). The hook set is `searchHooks` in `src/hooks.ts`, not
  exported; `searches.$testReset()` forgets the hooks too. A driver built on another repo's driver
  gives `shareOf` the root's area (couchbase and mongo: `document`, postgres: `sql`, redis:
  `cache`); it records the shared connection, which `opened` sends as `sharedWith`.
- A connection's own hooks: `.hook(...)` of `SearchSetup` collects them into a `HookSet` made for the
  connection, which the factory gets as its fourth argument and the driver passes on to
  `SearchBase`'s constructor after the library (`undefined` without one), as it passes `.native(...)`.
  The base gives it as `own` to `sourceHookTool.opened` and `closed`; `searches.hook(...)` takes
  `HookAddOptions` (`override`). A new driver forwards `hooks` the same way. A connection that
  a driver built on another repo's driver opens for itself (`$leyyo.build()` of `DocumentCouchbase`,
  `DocumentMongodb`, `SqlPostgres`, `CacheRedis`) gets none of the engine's own hooks: its events go
  to the defaults (every data source, the root's area).
- Every package registers itself with `packageGuard` in `src/leyyo/guard.ts`, the first import of its
  `index.ts`.
- Error and literal texts live in `src/assets/i18n/en.json` (the leyyo `txt` rule); a test checks
  them.

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`, named by their id
  (`[search-t12] ...`, numbers from `commands/next-id.cjs` of leyyo/common-mono).
- `describe`/`test` are imported from `vitest` (never `it`); assertions use `node:assert`
  (`import { strict as assert } from 'node:assert'`), and `testMatch` of `@leyyo/core/testing`
  where it has no form (`same`, `like`, `error`, `anyOf`, `text`, `someOf`). Never Vitest's
  `expect`; ESLint asks for `test` and for an assertion in every test.
- Test runs are quiet: console output shows only for failing tests.
- The shared test helpers come from the registry: `guardSuite` of `@leyyo/test/vitest` is every
  package's `guard.test.ts`; `dataSourceContractSuite` tests the contract of the area (pool, setup,
  host, attach guard, optional connections, closed and dropped connections, health checks, hooks, metrics) through the fake engine of the base
  (`contract.test.ts`); `testTool` of `@leyyo/core/testing` gives the config sources, the error
  and rejection readers, `settle`, the recording transport and the server keys (`envOf`).
- The memory implementation of the base (`prv.6.8`) is `SearchMemory`; the shared suite of
  `@leyyo/search-testing` (`searchSuite`) runs against it, and every driver runs it too. The
  in-process drivers (FlexSearch, Fuse.js, Orama, MiniSearch) run it always; the others when their
  own keys are set (`dsr.7.1`); the values are in the "Env" blocks of the leyyo catalog
  (`test-containers/README.md` of leyyo/docker-compose):
  | Keys                                                                                             | Local container      |
  | ------------------------------------------------------------------------------------------------ | -------------------- |
  | `SEARCH_ELASTIC_NODES` (`;`-separated), `_API_KEY` or `_USERNAME`/`_PASSWORD`                    | `ly-elasticsearch`   |
  | `SEARCH_OPEN_NODES`, `_USERNAME`, `_PASSWORD`                                                    | `ly-opensearch`      |
  | `SEARCH_MEILI_URL`, `_API_KEY`                                                                   | `ly-meilisearch`     |
  | `SEARCH_TYPESENSE_NODES`, `_API_KEY`                                                             | `ly-typesense`       |
  | `SEARCH_MANTICORE_URL`                                                                           | `ly-manticore`       |
  | `SEARCH_SOLR_URL`                                                                                | `ly-solr`            |
  | `SEARCH_POSTGRES_PASSWORD`; the rest falls back to `SQL_POSTGRES_*`                              | `ly-postgres`        |
  | `SEARCH_COUCHBASE_PASSWORD`; the rest falls back to `DOCUMENT_COUCHBASE_*` (bucket `leyyo_test`) | `ly-couchbase`       |
  | `SEARCH_MONGO_URL` (a secret, no fallback), `_DATABASE`                                          | `ly-mongo-atlas`     |
  | `SEARCH_REDIS_URL` (a secret, no fallback)                                                       | `ly-redis` (Redis 8) |
  | `SEARCH_ALGOLIA_APP_ID`, `_API_KEY`                                                              | none (an account)    |
  | `SEARCH_AZURE_ENDPOINT`, `_API_KEY`                                                              | none (a service)     |
- A local run, on the containers of the leyyo catalog, whose Env blocks give the variables:
  `ly-elasticsearch`, `ly-opensearch`, `ly-meilisearch`, `ly-typesense`, `ly-couchbase`
  (Couchbase 8, with the Search service; `couchbase://127.0.0.1:41210?network=external`),
  `ly-postgres`, `ly-mongo-atlas`, `ly-redis`, `ly-manticore` and `ly-solr`. Start one with
  `docker compose -f ~/projects/leyyo/docker-compose/test-containers/compose.yaml --profile solr up -d`.
- A run against the real servers is recorded in `docs/real-runs.json`: every suite gated on a
  server's keys says what it runs against (`vitestKit.useRealRun(...)` of `@leyyo/test/vitest`,
  first in its `describe`). Record with a full run, the server keys set and `LEYYO_REAL_RUNS=1`
  (`LEYYO_REAL_RUNS=1 npm test`), never with a filter (`-t`, one file): the line counts the tests
  that ran. Without the switch nothing is written.

## Before committing

`npm run check` must pass. Packages version on their own: every commit raises the version of each package it changes and leaves the others as they are. Stage the files (`git add`), then `leyyo commit "<message>"` raises the build number of the changed packages when needed (`leyyo bump minor -w <workspace>` and the like for a bigger step). The pre-commit hook (`leyyo guard`) refuses a commit that leaves a changed package at its version in `HEAD` or moves the version of a package that did not change.
