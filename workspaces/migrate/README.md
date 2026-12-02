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

               ░██                            ░██
                                              ░██
░█████████████ ░██ ░████████░██░████░██████░████████░███████
░██   ░██   ░██░██░██    ░██░███         ░██  ░██  ░██    ░██
░██   ░██   ░██░██░██    ░██░██     ░███████  ░██  ░█████████
░██   ░██   ░██░██░██   ░███░██    ░██   ░██  ░██  ░██
░██   ░██   ░██░██ ░█████░██░██     ░█████░██  ░████░███████
                         ░██
                   ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 search
🟩 database
🟩 migration
🟩 seed
🟩 reindex
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/search-migrate

Versioned changes (migrations) and starting data (seeds) of the search engines of
`@leyyo/search`, on the shared engine of `@leyyo/migrate`: forward only, each step once, recorded
in the engine itself.

## Steps

An engine has no statements to put in files, so every step is code:

```ts
import { searchMigrations } from '@leyyo/search-migrate';

searchMigrations.define({
  connection: 'main',
  version: 2,
  name: 'products-with-brand',
  up: async (catalog) => {
    await catalog.ensureIndex('products_v2', { fields: { name: 'text', brand: 'keyword' } });
    // copy the documents of products_v1 into products_v2, then switch the alias with native
  },
});
```

- **What a step does.** `ensureIndex` for a new index or new fields, `dropIndex`, a reindex into an
  index of its own and the switch of an alias through `native`, settings and synonyms through
  `native`. `ensureIndex` at start keeps making the indexes a process declares; a migration is for
  what must happen once.
- **History and lease.** On an engine with records (`hasRecords`: Elasticsearch, OpenSearch,
  Solr, MongoDB, Couchbase, Redis, PostgreSQL and the engines in the process) the history and the
  lease are two records (`leyyo-migrate:history`, `leyyo-migrate:lease`), written atomically: of
  several pods that start together one runs the steps and the others wait up to 5 minutes
  (`MigrateLockTimeoutError`); the lease of a pod that died is taken over once its time is up.
  A history whose compare-and-set fails (another runner wrote it since this one read it: the
  lease no longer guards the run) stops the run with `MigrateLeaseLostError` (2026-11-26); the
  step it just ran stays unrecorded and runs again on the next run, so steps are written to
  run again. Before, the failed write was ignored and the next steps ran as if it was recorded.
- **Engines without records.** Meilisearch, Typesense, Algolia, Azure AI Search and Manticore have
  no conditional write, so nothing could keep two pods apart: their migrations run only from a task
  (`leyyo run search.migrate` in a deploy job, one process), and at start they fail with
  `leyyo.search.migrate.task-only` (decided 2026-11-20). Their history is the document `history` of
  the index `leyyo_migrations`.
- **No transaction.** A failing step may leave part of its work done (and not recorded): write
  steps that may run again (`ensureIndex`, a reindex into a new index).

## Running

| How                        | What                                                                |
| -------------------------- | ------------------------------------------------------------------- |
| `leyyo run search.migrate` | the migrations of every attached engine (`leyyo migrate search`)    |
| `leyyo run search.seed`    | the seeds of `DEPLOY_ENV`                                           |
| `... --elastic`            | only the Elasticsearch engine `main`; `--<tech> [name]` may repeat  |
| `SEARCH_MIGRATE_ON_START`  | migrations at start (`leyyo start --migrate`), engines with records |
| `SEARCH_SEED_ON_START`     | seeds at start (`leyyo start --seed`), engines with records         |
| `searchMigrate.migrate()`  | the same from code; `.seed(...)`                                    |

With `SEARCH_MIGRATE_ON_START` on, every attached engine opens at start, before the migrations
run, as an eager one does: a required engine that cannot open stops the start, an optional one is
marked down and tried again in the background. Without it an engine opens on its first call.
`SEARCH_SEED_ON_START` opens nothing by itself, unlike `SEARCH_MIGRATE_ON_START`: the seeds run at
the end of bootstrap, an engine that has seeds opens on the run's first call to it (the read of
its history, on every engine, those in the process too), and an engine without seeds stays idle.
A seed is recorded in the history (`seed:<version>`), so a second start skips it.

An optional engine (`.optional()`) that is down at start stops neither: it is skipped with a
warning, and its migrations, then its seeds, run when it is back (`Connection.onRestore` of
`@leyyo/core`), retried with backoff until they succeed; its health check is `DOWN` meanwhile
(search-t383). A required engine that is down still stops the start (search-t384).

## Testing

`SearchMemory` of `@leyyo/search/testing` keeps its records in the process, so the migrations of a
test run with no server.
