import { config, connections, Injectable, OnBootstrap, tasks } from '@leyyo/core';
import { SearchHost, searches } from '@leyyo/search';
import { migrateHooks } from '@leyyo/migrate';
import { searchMigrate } from './area.ts';
import { SearchMigrateConfig, SearchSeedConfig } from './config.ts';

/** The longest timeout a Node.js timer takes: the hooks wait as long as the steps take. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * Applies the migrations at bootstrap when `SEARCH_MIGRATE_ON_START` is on: after `SearchHost`
 * registered the connections, it opens every attached engine (an engine opens on its first call
 * otherwise), then applies them, before the ready stage. A run of `leyyo run` skips it. Joins the
 * application when the package is imported.
 */
@Injectable()
export class SearchMigrateHost {
  /**
   * Opens every attached connection and applies its pending migrations, when asked to.
   * @throws {BaseError} the error of a required engine that cannot open, which stops the start.
   */
  @OnBootstrap({ after: [SearchHost], timeoutMs: MAX_TIMER_MS })
  async migrate(): Promise<void> {
    if (!tasks.isTask && config.get(SearchMigrateConfig).onStart) {
      await this._openAll();
      await searchMigrate.migrate();
    }
  }

  /**
   * Opens every attached engine at start, as an eager one opens: a required one that fails stops
   * the start; an optional one is marked down and tried again in the background by `connections`.
   */
  private async _openAll(): Promise<void> {
    await Promise.all(
      searches.list().map(async (engine) => {
        const connection = connections.find('search', engine.name);
        if (connection === undefined) {
          return;
        }
        try {
          await connection.ensureOpen();
        } catch (e) {
          if (connection.isRequired) {
            throw e;
          }
        }
      }),
    );
  }
}

/**
 * Applies the seeds of `DEPLOY_ENV` at the end of bootstrap when `SEARCH_SEED_ON_START` is on:
 * after the migrations and every other bootstrap hook (but the seeds of the other areas), before the
 * ready stage. A run of `leyyo run` skips it. Joins the application when the package is imported.
 */
@Injectable()
export class SearchSeedHost {
  /** Applies the pending seeds of every attached connection, when asked to. */
  @OnBootstrap(migrateHooks.seedHook(() => SearchSeedHost, MAX_TIMER_MS))
  async seed(): Promise<void> {
    if (!tasks.isTask && config.get(SearchSeedConfig).onStart) {
      await searchMigrate.seed();
    }
  }
}
