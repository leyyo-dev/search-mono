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
- **History.** On an engine with records (`hasRecords`: Elasticsearch, OpenSearch, Solr, MongoDB,
  Couchbase, Redis, PostgreSQL and the engines in the process) the history is a record,
  `leyyo-migrate:history:<service>:<connection>`, written atomically.
- **One history per application.** `<service>` is the name of the application
  (`systemInfo.serviceName`, the package name without its scope), or `SEARCH_MIGRATE_SERVICE`. Set
  it where a job of another package runs the migrations, so its history is the application's, and
  to the old name when a package or a connection is renamed.

  **Behaviour change (2026-12-25):** until then one history held the steps of every application and
  connection on an engine, so version 1 of a second one counted as applied and never ran
  (search-t451). The shared history is still read, never written: a step in it counts when its
  version and its name are those of a step of this application; one of another name is pending,
  with a warning (search-t452). So **a step that was renamed after it ran runs again** on the first
  run after the update. While pods of an older version still run migrations, they do not see the
  steps of the new history.

- **One pod.** `migrateLock` of `@leyyo/migrate` holds the run: the lock `migrate:<tech>/<name>`
  in the lock store the application attaches, `LockRecords.create().configure({ store: 'main' }).attach()` of
  `@leyyo/lock-records` or `LockCache.create().configure({ cache: 'main' }).attach()` of `@leyyo/lock-cache` on Redis
  (2026-12-02; a lease record of the engine before, judged by the clocks of the pods). It is judged by the
  clock of the lock store, renewed every 20 seconds (a lease lasts 60) and freed at the end.
  Another pod waits up to 5 minutes, then fails with `MigrateLockTimeoutError`; the lock of a pod
  that died is taken once its lease ends. A lock lost before a step (`MigrateLeaseLostError`)
  stops the run. A run without a lock store stops with a developer error that names what to attach.
  A history whose compare-and-set fails (another runner wrote it since this one read it: the
  lock no longer guards the run) stops the run with `MigrateLeaseLostError` (2026-11-26); the
  step it just ran stays unrecorded and runs again on the next run, so steps are written to
  run again. Before, the failed write was ignored and the next steps ran as if it was recorded.
- **Engines without records.** Meilisearch, Typesense, Algolia, Azure AI Search and Manticore have
  no conditional write, so nothing could keep two pods apart: their migrations run only from a task
  (`leyyo run search.migrate` in a deploy job, one process), and at start they fail with
  `leyyo.search.migrate.task-only` (decided 2026-11-20). Their history is the document
  `<service>__<connection>` of the index `leyyo_migrations`.
- **No transaction.** A failing step may leave part of its work done (and not recorded): write
  steps that may run again (`ensureIndex`, a reindex into a new index).

## Running

| How                           | What                                                                               |
| ----------------------------- | ---------------------------------------------------------------------------------- |
| `leyyo run search.migrate`    | the migrations of every attached engine (`leyyo migrate search`)                   |
| `leyyo run search.seed`       | the seeds of `DEPLOY_ENV`                                                          |
| `... --elastic`               | only the Elasticsearch engine `main`; `--<tech> [name]` may repeat                 |
| `SEARCH_MIGRATE_ON_START`     | migrations at start (`leyyo start --migrate`), engines with records                |
| `SEARCH_SEED_ON_START`        | seeds at start (`leyyo start --seed`), engines with records                        |
| `SEARCH_MIGRATE_SHOULD_CHECK` | with `SEARCH_MIGRATE_ON_START` off, a check of the history at start, on by default |
| `searchMigrate.migrate()`     | the same from code; `.seed(...)`                                                   |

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

An engine attached after the migrations of the start ran gets its steps in the same start: one
attached inside a bootstrap hook is opened, migrated (or checked) and seeded at the end of
bootstrap, before the ready stage; one attached inside a ready hook at `verify`, after every ready
hook and before the application counts as running; its migrations always before its seeds
(search-t434). A failing step stops the start (search-t435), and a late optional engine that is
down waits for its return like any other (search-t436). An engine attached while the application
runs gets nothing by itself, because no start is left to fail: the application runs them and
handles the error, `await searchMigrate.migrate(['--elastic', 'tenant-7'])`, then
`searchMigrate.seed(...)`.

The application is told so, once per engine: a developer warning,
`leyyo.search.migrate.late.source`, with the name (`engine`), the `driver`, what the start would
have run (`skipped`: `migrations`, `seeds`) and the call that runs it as its `fix`. It is logged
when at least one of `SEARCH_MIGRATE_ON_START` and `SEARCH_SEED_ON_START` is on (with both off
nothing runs at start either), never for one attached during the start, and never in a task.
Nothing is run, nothing is opened and nothing is counted for it: the pending steps are known only
from the history, which needs an open engine. An application that attaches engines while it runs
on purpose (a tenant per engine) and migrates them itself silences the key in its settings
(the warning settings of `@leyyo/core`). The warning needs `@leyyo/core` 2.0.270 or later, for `observe` of its attach watch (sql-t462, an id of the sql block; decided
2026-12-23 by proposal, by the session that works the todo, not by the user yet).

Where the migrations do not run at start (`SEARCH_MIGRATE_ON_START` off, and not a task),
`SearchMigrateHost` checks them instead (`SEARCH_MIGRATE_SHOULD_CHECK`, on by default;
`searchMigrate.check()` from code): it reads the history of every engine that has migrations without
the lock, its record, or on an engine without records its document of `leyyo_migrations`, looked up with `hasIndex` first, and logs the warning `The history has steps the code does not` (with `versions`
and the code's `latest`) when the history holds a step the code lacks, so a pod of an older image
says its schema is ahead of it (search-t421). It never creates the history: a missing one reads as
empty. A history that cannot be read is logged at `debug`. The check opens such a engine at
start, as the migrations would; turn it off where a engine must stay closed until its first call.

## Testing

`SearchMemory` of `@leyyo/search/testing` keeps its records in the process, so the migrations of a
test run with no server. The lock takes the memory store of `@leyyo/lock`:
`locks.attachMemory()` before, `locks.$testReset()` after each test.
