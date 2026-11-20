import { config, Injectable, OnBootstrap, tasks } from '@leyyo/core';
import { SearchHost } from '@leyyo/search';
import { migrateHooks } from '@leyyo/migrate';
import { searchMigrate } from './area.ts';
import { SearchMigrateConfig, SearchSeedConfig } from './config.ts';

/** The longest timeout a Node.js timer takes: the hooks wait as long as the steps take. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * Applies the migrations at bootstrap when `SEARCH_MIGRATE_ON_START` is on: after `SearchHost`
 * opened the connections, before the ready stage. A run of `leyyo run` skips it. Joins the
 * application when the package is imported.
 */
@Injectable()
export class SearchMigrateHost {
  /** Applies the pending migrations of every attached connection, when asked to. */
  @OnBootstrap({ after: [SearchHost], timeoutMs: MAX_TIMER_MS })
  async migrate(): Promise<void> {
    if (!tasks.isTask && config.get(SearchMigrateConfig).onStart) {
      await searchMigrate.migrate();
    }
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
