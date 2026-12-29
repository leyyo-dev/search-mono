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

_Common interfaces and adapters for search backends._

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

| Workspace                                                                              | Package                                                                              | What it is                                                                                                                                                                  |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [base](https://github.com/leyyo-dev/search-mono/tree/main/workspaces/base)             | [`@leyyo/search`](https://www.npmjs.com/package/@leyyo/search)                       | The search base of the Leyyo platform for Node.js: named engines, indexes, documents, full-text search with filters, sorts and pages, one set of errors and a memory engine |
| [testing](https://github.com/leyyo-dev/search-mono/tree/main/workspaces/testing)       | [`@leyyo/search-testing`](https://www.npmjs.com/package/@leyyo/search-testing)       | the shared driver tests, on Vitest; a dev dependency of tests only                                                                                                          |
| [elastic](https://github.com/leyyo-dev/search-mono/tree/main/workspaces/elastic)       | [`@leyyo/search-elastic`](https://www.npmjs.com/package/@leyyo/search-elastic)       | The Elasticsearch driver of the Leyyo search base, on @elastic/elasticsearch                                                                                                |
| [open](https://github.com/leyyo-dev/search-mono/tree/main/workspaces/open)             | [`@leyyo/search-open`](https://www.npmjs.com/package/@leyyo/search-open)             | The OpenSearch driver of the Leyyo search base, on @opensearch-project/opensearch                                                                                           |
| [meili](https://github.com/leyyo-dev/search-mono/tree/main/workspaces/meili)           | [`@leyyo/search-meili`](https://www.npmjs.com/package/@leyyo/search-meili)           | The Meilisearch driver of the Leyyo search base, on meilisearch                                                                                                             |
| [typesense](https://github.com/leyyo-dev/search-mono/tree/main/workspaces/typesense)   | [`@leyyo/search-typesense`](https://www.npmjs.com/package/@leyyo/search-typesense)   | The Typesense driver of the Leyyo search base, on typesense                                                                                                                 |
| [flex](https://github.com/leyyo-dev/search-mono/tree/main/workspaces/flex)             | [`@leyyo/search-flex`](https://www.npmjs.com/package/@leyyo/search-flex)             | The FlexSearch driver of the Leyyo search base, in process, on flexsearch                                                                                                   |
| [fuse](https://github.com/leyyo-dev/search-mono/tree/main/workspaces/fuse)             | [`@leyyo/search-fuse`](https://www.npmjs.com/package/@leyyo/search-fuse)             | The Fuse.js driver of the Leyyo search base, in process, on fuse.js                                                                                                         |
| [algolia](https://github.com/leyyo-dev/search-mono/tree/main/workspaces/algolia)       | [`@leyyo/search-algolia`](https://www.npmjs.com/package/@leyyo/search-algolia)       | The Algolia driver of the Leyyo search base, on algoliasearch                                                                                                               |
| [couchbase](https://github.com/leyyo-dev/search-mono/tree/main/workspaces/couchbase)   | [`@leyyo/search-couchbase`](https://www.npmjs.com/package/@leyyo/search-couchbase)   | The Couchbase (Search service) driver of the Leyyo search base, on couchbase through @leyyo/document-couchbase                                                              |
| [postgres](https://github.com/leyyo-dev/search-mono/tree/main/workspaces/postgres)     | [`@leyyo/search-postgres`](https://www.npmjs.com/package/@leyyo/search-postgres)     | The PostgreSQL (full-text search) driver of the Leyyo search base, on pg through @leyyo/sql-postgres                                                                        |
| [mongo](https://github.com/leyyo-dev/search-mono/tree/main/workspaces/mongo)           | [`@leyyo/search-mongo`](https://www.npmjs.com/package/@leyyo/search-mongo)           | The MongoDB (Atlas Search) driver of the Leyyo search base, on mongodb through @leyyo/document-mongodb                                                                      |
| [redis](https://github.com/leyyo-dev/search-mono/tree/main/workspaces/redis)           | [`@leyyo/search-redis`](https://www.npmjs.com/package/@leyyo/search-redis)           | The Redis (Redis Query Engine) driver of the Leyyo search base, on node-redis through @leyyo/cache-redis                                                                    |
| [manticore](https://github.com/leyyo-dev/search-mono/tree/main/workspaces/manticore)   | [`@leyyo/search-manticore`](https://www.npmjs.com/package/@leyyo/search-manticore)   | The Manticore Search driver of the Leyyo search base, on manticoresearch                                                                                                    |
| [solr](https://github.com/leyyo-dev/search-mono/tree/main/workspaces/solr)             | [`@leyyo/search-solr`](https://www.npmjs.com/package/@leyyo/search-solr)             | The Apache Solr driver of the Leyyo search base, on HttpClient of @leyyo/http                                                                                               |
| [orama](https://github.com/leyyo-dev/search-mono/tree/main/workspaces/orama)           | [`@leyyo/search-orama`](https://www.npmjs.com/package/@leyyo/search-orama)           | The Orama driver of the Leyyo search base, in process, on @orama/orama                                                                                                      |
| [minisearch](https://github.com/leyyo-dev/search-mono/tree/main/workspaces/minisearch) | [`@leyyo/search-minisearch`](https://www.npmjs.com/package/@leyyo/search-minisearch) | The MiniSearch driver of the Leyyo search base, in process, on minisearch                                                                                                   |
| [azure](https://github.com/leyyo-dev/search-mono/tree/main/workspaces/azure)           | [`@leyyo/search-azure`](https://www.npmjs.com/package/@leyyo/search-azure)           | The Azure AI Search driver of the Leyyo search base, on @azure/search-documents                                                                                             |
| [migrate](https://github.com/leyyo-dev/search-mono/tree/main/workspaces/migrate)       | [`@leyyo/search-migrate`](https://www.npmjs.com/package/@leyyo/search-migrate)       | Migrations and seeds of the search engines on @leyyo/migrate: steps in code under the lock of @leyyo/lock, or from one task on an engine without records                    |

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
