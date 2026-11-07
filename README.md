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
named, set up the same way for every engine, opens at bootstrap and closes at shutdown, and is
injected into services. It makes indexes with typed fields, writes documents and searches them
with a free-text query and the filters, sorts and pages of the leyyo list filters; everything else
goes through the library's own client (`native`). Errors of every library come out as the same
error classes. All workspaces share one version.

| Workspace | Folder                 | Package                   | What it is                                                                                                                                                                                           |
| --------- | ---------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| base      | `workspaces/base`      | `@leyyo/search`           | The search base of the Leyyo platform for Node.js: named engines, indexes, documents, full-text search with filters, sorts and pages, one set of errors, a memory engine and the shared driver tests |
| elastic   | `workspaces/elastic`   | `@leyyo/search-elastic`   | The Elasticsearch driver of the Leyyo search base, on @elastic/elasticsearch                                                                                                                         |
| open      | `workspaces/open`      | `@leyyo/search-open`      | The OpenSearch driver of the Leyyo search base, on @opensearch-project/opensearch                                                                                                                    |
| meili     | `workspaces/meili`     | `@leyyo/search-meili`     | The Meilisearch driver of the Leyyo search base, on meilisearch                                                                                                                                      |
| typesense | `workspaces/typesense` | `@leyyo/search-typesense` | The Typesense driver of the Leyyo search base, on typesense                                                                                                                                          |
| flex      | `workspaces/flex`      | `@leyyo/search-flex`      | The FlexSearch driver of the Leyyo search base, in process, on flexsearch                                                                                                                            |
| fuse      | `workspaces/fuse`      | `@leyyo/search-fuse`      | The Fuse.js driver of the Leyyo search base, in process, on fuse.js                                                                                                                                  |
| algolia   | `workspaces/algolia`   | `@leyyo/search-algolia`   | The Algolia driver of the Leyyo search base, on algoliasearch                                                                                                                                        |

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
