import {
  config,
  connections,
  developerWarnings,
  Injectable,
  OnBootstrap,
  OnVerify,
  tasks,
} from '@leyyo/core';
import { SearchHost, searches } from '@leyyo/search';
import { createStartRuns, migrateHooks } from '@leyyo/migrate';
import { searchArea } from './area.ts';
import { SearchMigrateConfig, SearchSeedConfig } from './config/migrate.config.ts';

/** The longest timeout a Node.js timer takes: the hooks wait as long as the steps take. */
const MAX_TIMER_MS = 2_147_483_647;

/** The steps of the start, engine by engine; nothing runs in a task. */
const searchStartRuns = createStartRuns({
  area: searchArea,
  label: 'search engine',
  watch: searches.$leyyo.watch,
  migrate: () => config.get(SearchMigrateConfig),
  seed: () => config.get(SearchSeedConfig),
  warn: (message, { connection, ...params }) => {
    // A search connection is an engine in every message and param of the area.
    developerWarnings.warn('leyyo.search.migrate.late.source', message, {
      engine: connection,
      ...params,
    });
  },
});

/**
 * Opens the attached engines before a pass of the start migrates them, as an eager one opens; the
 * steps alone would open only the engines that have some.
 */
class SearchStartOpener {
  /**
   * Opens every attached engine that is not open yet when `SEARCH_MIGRATE_ON_START` is on; not in
   * a task. An optional one that fails is marked down and tried again in the background by
   * `connections`.
   * @throws {BaseError} the error of a required engine that cannot open.
   */
  async open(): Promise<void> {
    if (tasks.isTask || !config.get(SearchMigrateConfig).onStart) {
      return;
    }
    await Promise.all(
      searches.list().map(async (engine) => {
        const connection = connections.find('search', engine.name);
        try {
          await connection?.ensureOpen();
        } catch (e) {
          if (connection?.isRequired !== false) {
            throw e;
          }
        }
      }),
    );
  }
}

/** Opens the engines for the passes of the start. */
const searchStartOpener = new SearchStartOpener();

/**
 * Applies the migrations at bootstrap when `SEARCH_MIGRATE_ON_START` is on: after `SearchHost`
 * registered the connections, it opens every attached engine (an engine opens on its first call
 * otherwise), then applies them, before the ready stage. An optional engine that is down is
 * skipped with a warning and migrated when it is back. With it off, it checks them
 * instead (`SEARCH_MIGRATE_SHOULD_CHECK`, on by default): a step the history has and the code
 * does not is a warning, so a pod of an older image says its schema is ahead of it. An engine
 * attached after it ran gets the same during the start: one attached inside a later bootstrap hook
 * before the seeds, at the end of bootstrap; one attached inside a ready hook at `verify`, before
 * the application counts as running. One attached while the application runs gets none: the
 * application calls `searchMigrate.migrate(['--<tech>', name])` itself, and a developer warning
 * says so once per engine (`leyyo.search.migrate.late.source`). A run of `leyyo run` skips all of
 * it. Joins the application when the package is imported.
 */
@Injectable()
export class SearchMigrateHost {
  /**
   * Opens every attached connection and applies its pending migrations, when asked to; an
   * optional engine that is down gets them on its return. Checks them against the history
   * otherwise.
   * @throws {BaseError} the error of a required engine that cannot open, which stops the start.
   */
  @OnBootstrap({ after: [SearchHost], timeoutMs: MAX_TIMER_MS })
  async migrate(): Promise<void> {
    await searchStartOpener.open();
    await searchStartRuns.migrate();
  }

  /**
   * Opens the engines attached inside a ready hook, after every ready hook, applies their pending
   * migrations, then their pending seeds, and ends the steps of the start; a failing one stops the
   * start, as at bootstrap.
   * @throws {BaseError} the errors of `migrate`.
   */
  @OnVerify({ after: [SearchHost], timeoutMs: MAX_TIMER_MS })
  async finish(): Promise<void> {
    await searchStartOpener.open();
    await searchStartRuns.finish();
  }
}

/**
 * Applies the seeds of `DEPLOY_ENV` at the end of bootstrap when `SEARCH_SEED_ON_START` is on:
 * after the migrations and every other bootstrap hook (but the seeds of the other areas), before the
 * ready stage. An optional engine that is down is skipped with a warning and seeded when it is
 * back, after its migrations. An engine attached inside a bootstrap hook after
 * `SearchMigrateHost` ran is migrated here first (whether the seeds are on or not), one attached
 * inside a ready hook is migrated and seeded at `verify`. A run of `leyyo run` skips it. Joins the application when the
 * package is imported.
 */
@Injectable()
export class SearchSeedHost {
  /**
   * Applies the pending migrations of the engines attached since `SearchMigrateHost` ran, then
   * the pending seeds of every attached connection, when asked to; an optional engine that is down
   * gets them on its return.
   * @throws {BaseError} the error of a required engine or of a failing seed.
   */
  @OnBootstrap(migrateHooks.seedHook(() => SearchSeedHost, MAX_TIMER_MS))
  async seed(): Promise<void> {
    await searchStartOpener.open();
    await searchStartRuns.seed();
  }
}
