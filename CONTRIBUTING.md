# Contributing

Leyyo monorepo of search engines (the leyyo `mon` rules). The base package `@leyyo/search` lives
in `workspaces/base`; every driver is `@leyyo/search-{role}` in `workspaces/{role}`. The root
`workspaces` field lists them in build order. The design and its decisions are in
`docs/design.md`, the later phases in `docs/todo.md`; `workspaces.md` lists the packages planned.
The developer tools (version, commit, publish, banner) come from the global leyyo CLI
(`npm i -g @leyyo/cli-runner`); nothing a CI runs needs it.

## Dependencies

- `@leyyo/core` comes from the registry (leyyo/common-mono publishes it). It is a peer dependency
  of every package, and a dev dependency for its own tests.
- `@leyyo/search` is a peer dependency of every driver, linked with `"*"` as a dev dependency.
- The library of a driver is installed by that driver only and re-exported from it
  (`elasticsearch`, `opensearch`, `meilisearch`, `typesense`, FlexSearch, `Fuse`,
  `algoliasearch`, `manticoresearch`, Orama, `MiniSearch`, `@azure/search-documents`).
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

- Search engines are not providers (`prv.6.1`): a driver extends `SearchEngine`, its setup
  `SearchSetup`; `.attach()` adds the engine to the pool (`searches.get(name)`, `@InjectSearch`),
  and `SearchHost` opens and closes them with the lifecycle.
- A driver's own setup method (`.elasticsearch(...)`, `.meilisearch(...)`) is required and takes
  the library's own options as they are.
- The base checks every argument before a driver sees it and hands it documents and conditions
  with dates as epoch milliseconds; a driver implements the protected methods (`makeIndex`,
  `updateIndex`, `upsertDocuments`, `searchDocuments`, ...), gives documents back exactly as it got
  them, and maps the errors of its library to the error classes of `@leyyo/search` in
  `errorClassOf`.
- The in-process drivers keep their documents in a map and filter, sort and page them with
  `searchMatcher`; their library only matches the text.
- When the application has imported `@leyyo/app-infra`, `SearchHost` registers a non-critical
  health check per engine (`search-<name>`, running `ping()`); the package never loads it itself.
- Every package registers itself with `packageGuard` in `src/guard.ts`, the first import of its
  `index.ts`.
- Error and literal texts live in `src/assets/i18n/en.json` (the leyyo `txt` rule); a test checks
  them.

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`, with hierarchical ids.
- Test runs are quiet: console output shows only for failing tests.
- The memory implementation of the base (`prv.6.8`) is `MemorySearchEngine`; the shared suite of
  `@leyyo/search/testing` (`searchSuite`) runs against it, and every driver runs it too. The
  in-process drivers (FlexSearch, Fuse.js, Orama, MiniSearch) run it always; the others when their
  address is set:
  | Variable                                                | Value                                                                                      |
  | ------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
  | `ELASTIC_URL`                                           | `http://localhost:9200`, security off                                                      |
  | `OPENSEARCH_URL`                                        | `http://localhost:9200`, security plugin off                                               |
  | `MEILI_URL`, `MEILI_KEY`                                | `http://localhost:7700` and its master key                                                 |
  | `TYPESENSE_URL`, `TYPESENSE_KEY`                        | `http://localhost:8108` and its API key                                                    |
  | `ALGOLIA_APP_ID`, `ALGOLIA_API_KEY`                     | an Algolia application and its admin API key                                               |
  | `COUCHBASE_SEARCH_URL`, `_USER`, `_PASSWORD`, `_BUCKET` | `couchbase://localhost` with the Search service; bucket `leyyo_test` by default            |
  | `POSTGRES_SEARCH_URL`                                   | `postgres://user:password@localhost:5432/database`                                         |
  | `MONGO_SEARCH_URL`                                      | `mongodb://localhost:27017/database?directConnection=true` (`mongodb/mongodb-atlas-local`) |
  | `REDIS_SEARCH_URL`                                      | `redis://localhost:6379` (Redis 8, the Query Engine built in)                              |
  | `MANTICORE_URL`                                         | `http://localhost:9308`                                                                    |
  | `SOLR_URL`                                              | `http://localhost:8983/solr`                                                               |
  | `AZURE_SEARCH_ENDPOINT`, `AZURE_SEARCH_KEY`             | an Azure AI Search service and its admin key                                               |
- A local run, in throwaway containers:
  `docker run -d --rm -p 39200:9200 -e discovery.type=single-node -e xpack.security.enabled=false elasticsearch:9.1.5`,
  `docker run -d --rm -p 39201:9200 -e discovery.type=single-node -e DISABLE_SECURITY_PLUGIN=true opensearchproject/opensearch:3`,
  `docker run -d --rm -p 37700:7700 -e MEILI_MASTER_KEY=leyyo-master-key-1234 getmeili/meilisearch` and
  `docker run -d --rm -p 38108:8108 typesense/typesense:29.0 --data-dir /tmp --api-key=leyyo-key`,
  then
  `ELASTIC_URL=http://localhost:39200 OPENSEARCH_URL=http://localhost:39201 MEILI_URL=http://localhost:37700 MEILI_KEY=leyyo-master-key-1234 TYPESENSE_URL=http://localhost:38108 TYPESENSE_KEY=leyyo-key npm test`.

## Before committing

`npm run check` must pass. Every commit raises the version, the same in every workspace:
`leyyo commit "<message>"` raises the build number when needed. The pre-commit hook
(`leyyo guard`) refuses a commit whose version is not greater than the one in `HEAD`.
