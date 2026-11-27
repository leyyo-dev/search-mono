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

░█████████████  ░███████ ░████████  ░███████
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██ ░███████ ░██    ░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/search-mono

Search engines of the Leyyo platform for Node.js: the search base and its drivers. An engine is
named, set up the same way for every engine, opens on its first call (at bootstrap when it is eager)
and closes at shutdown, and is injected into services. It makes indexes with typed fields, writes
documents and searches them with a free-text query and the filters, sorts and pages of the leyyo
list filters; everything else goes through the library's own client (`native`). Errors of every
library come out as the same error classes. Each workspace versions on its own.

| Workspace  | Folder                  | Package                    | What it is                                                                                                                                                                                           |
| ---------- | ----------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| base       | `workspaces/base`       | `@leyyo/search`            | The search base of the Leyyo platform for Node.js: named engines, indexes, documents, full-text search with filters, sorts and pages, one set of errors, a memory engine and the shared driver tests |
| elastic    | `workspaces/elastic`    | `@leyyo/search-elastic`    | The Elasticsearch driver of the Leyyo search base, on @elastic/elasticsearch                                                                                                                         |
| open       | `workspaces/open`       | `@leyyo/search-open`       | The OpenSearch driver of the Leyyo search base, on @opensearch-project/opensearch                                                                                                                    |
| meili      | `workspaces/meili`      | `@leyyo/search-meili`      | The Meilisearch driver of the Leyyo search base, on meilisearch                                                                                                                                      |
| typesense  | `workspaces/typesense`  | `@leyyo/search-typesense`  | The Typesense driver of the Leyyo search base, on typesense                                                                                                                                          |
| flex       | `workspaces/flex`       | `@leyyo/search-flex`       | The FlexSearch driver of the Leyyo search base, in process, on flexsearch                                                                                                                            |
| fuse       | `workspaces/fuse`       | `@leyyo/search-fuse`       | The Fuse.js driver of the Leyyo search base, in process, on fuse.js                                                                                                                                  |
| algolia    | `workspaces/algolia`    | `@leyyo/search-algolia`    | The Algolia driver of the Leyyo search base, on algoliasearch                                                                                                                                        |
| couchbase  | `workspaces/couchbase`  | `@leyyo/search-couchbase`  | The Couchbase (Search service) driver of the Leyyo search base, on couchbase through @leyyo/document-couchbase                                                                                       |
| postgres   | `workspaces/postgres`   | `@leyyo/search-postgres`   | The PostgreSQL (full-text search) driver of the Leyyo search base, on pg through @leyyo/sql-postgres                                                                                                 |
| mongo      | `workspaces/mongo`      | `@leyyo/search-mongo`      | The MongoDB (Atlas Search) driver of the Leyyo search base, on mongodb through @leyyo/document-mongodb                                                                                               |
| redis      | `workspaces/redis`      | `@leyyo/search-redis`      | The Redis (Redis Query Engine) driver of the Leyyo search base, on node-redis through @leyyo/cache-redis                                                                                             |
| manticore  | `workspaces/manticore`  | `@leyyo/search-manticore`  | The Manticore Search driver of the Leyyo search base, on manticoresearch                                                                                                                             |
| solr       | `workspaces/solr`       | `@leyyo/search-solr`       | The Apache Solr driver of the Leyyo search base, on HttpClient of @leyyo/http                                                                                                                        |
| orama      | `workspaces/orama`      | `@leyyo/search-orama`      | The Orama driver of the Leyyo search base, in process, on @orama/orama                                                                                                                               |
| minisearch | `workspaces/minisearch` | `@leyyo/search-minisearch` | The MiniSearch driver of the Leyyo search base, in process, on minisearch                                                                                                                            |
| azure      | `workspaces/azure`      | `@leyyo/search-azure`      | The Azure AI Search driver of the Leyyo search base, on @azure/search-documents                                                                                                                      |
| migrate    | `workspaces/migrate`    | `@leyyo/search-migrate`    | Migrations and seeds of the search engines on @leyyo/migrate: steps in code under a lease record, or from one task on an engine without records                                                      |

The packages planned are in `workspaces.md`, the design in `docs/design.md`.

## Commands

| Command                    | What it does                                                           |
| -------------------------- | ---------------------------------------------------------------------- |
| `npm run check`            | typecheck, lint, format check, knip and the tests                      |
| `npm run build`            | builds every workspace into its `dist/`                                |
| `npm test`                 | runs the tests; a server's suite runs only when its address is set     |
| `npm run test:dist`        | runs the tests against the built `dist/` output                        |
| `npm run fix`              | formats and fixes lint problems                                        |
| `leyyo commit "<message>"` | commits everything, raising the version of every workspace when needed |
| `leyyo publish`            | pushes, tests, builds and publishes every workspace the registry lacks |
