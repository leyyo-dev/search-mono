import {
  config,
  connections,
  DeveloperError,
  Injectable,
  logger,
  OnBootstrap,
  OnShutdown,
  tasks,
  testResets,
} from '@leyyo/core';
import { SearchHost, searches, type SearchBase } from '@leyyo/search';
import { migrateHooks, migrateRunner, type MigrateKind } from '@leyyo/migrate';
import { searchArea, searchMigrate } from './area.ts';
import { SearchMigrateConfig, SearchSeedConfig } from './config.ts';

/** The longest timeout a Node.js timer takes: the hooks wait as long as the steps take. */
const MAX_TIMER_MS = 2_147_483_647;

const log = logger.named('leyyo.search-migrate.SearchStartRuns');

/** The order the steps of an engine that was down run in on its return. */
const KIND_ORDER: readonly MigrateKind[] = ['migration', 'seed'];

/**
 * The steps that run at start (`SEARCH_MIGRATE_ON_START`, `SEARCH_SEED_ON_START`), engine by
 * engine. An engine whose setup said `.optional()` and that is down never stops the start: it is
 * logged, and its steps run when it is back (`Connection.onRestore` of `@leyyo/core`), the
 * migrations before the seeds, retried with backoff until they succeed.
 */
class SearchStartRuns {
  /** The engines that wait for their return, by name, with the kinds of steps still to run. */
  private readonly _waiting = new Map<
    string,
    { readonly kinds: Set<MigrateKind>; readonly off: () => void }
  >();

  /**
   * Runs the steps of a kind on every attached engine that has some, one engine after another.
   * @throws {BaseError} the error of a required engine or of a failing step, which stops the start.
   */
  async run(kind: MigrateKind): Promise<void> {
    for (const engine of searches.list()) {
      const waiting = this._waiting.get(engine.name);
      if (waiting !== undefined) {
        // Down still: the steps of this kind run on its return, after the ones before them.
        waiting.kinds.add(kind);
        continue;
      }
      try {
        await this._runOn(engine, kind);
      } catch (e) {
        const connection = connections.find('search', engine.name);
        if (
          connection === undefined ||
          connection.isRequired ||
          connection.isUp ||
          e instanceof DeveloperError
        ) {
          throw e;
        }
        log.warn('An optional search engine is down; its steps run when it is back', e, {
          engine: engine.name,
          kind,
        });
        const kinds = new Set<MigrateKind>([kind]);
        const off = connection.onRestore(async () => {
          for (const k of KIND_ORDER) {
            if (kinds.has(k)) {
              await this._runOn(engine, k);
              kinds.delete(k);
            }
          }
          off();
          this._waiting.delete(engine.name);
          log.info('The steps of a search engine ran on its return', { engine: engine.name });
        });
        this._waiting.set(engine.name, { kinds, off });
      }
    }
  }

  /** Forgets the engines that wait; `connections.stop('search')` removes their listeners too. */
  stop(): void {
    for (const waiting of this._waiting.values()) {
      waiting.off();
    }
    this._waiting.clear();
  }

  /** Runs the steps of a kind of one engine; nothing for an engine without steps of the kind. */
  private async _runOn(engine: SearchBase, kind: MigrateKind): Promise<void> {
    await migrateRunner.run({ ...searchArea, connections: () => [engine] }, kind);
  }
}

/** The steps of each engine at start, and the engines that wait for their return. */
const searchStartRuns = new SearchStartRuns();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.search-migrate.searchStartRuns', () => {
  searchStartRuns.stop();
});

/**
 * Applies the migrations at bootstrap when `SEARCH_MIGRATE_ON_START` is on: after `SearchHost`
 * registered the connections, it opens every attached engine (an engine opens on its first call
 * otherwise), then applies them, before the ready stage. An optional engine that is down is
 * skipped with a warning and migrated when it is back. With it off, it checks them
 * instead (`SEARCH_MIGRATE_SHOULD_CHECK`, on by default): a step the history has and the code
 * does not is a warning, so a pod of an older image says its schema is ahead of it. A run of
 * `leyyo run` skips both. Joins the
 * application when the package is imported.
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
    searchStartRuns.stop();
    if (tasks.isTask) {
      return;
    }
    const options = config.get(SearchMigrateConfig);
    if (options.onStart) {
      await this._openAll();
      await searchStartRuns.run('migration');
    } else if (options.shouldCheck) {
      await searchMigrate.check();
    }
  }

  /** Forgets the engines that wait for their return, before `SearchHost` closes them. */
  @OnShutdown({ before: [SearchHost] })
  stop(): void {
    searchStartRuns.stop();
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
 * ready stage. An optional engine that is down is skipped with a warning and seeded when it is
 * back, after its migrations. A run of `leyyo run` skips it. Joins the application when the
 * package is imported.
 */
@Injectable()
export class SearchSeedHost {
  /**
   * Applies the pending seeds of every attached connection, when asked to; an optional engine that
   * is down gets them on its return.
   * @throws {BaseError} the error of a required engine or of a failing seed.
   */
  @OnBootstrap(migrateHooks.seedHook(() => SearchSeedHost, MAX_TIMER_MS))
  async seed(): Promise<void> {
    if (!tasks.isTask && config.get(SearchSeedConfig).onStart) {
      await searchStartRuns.run('seed');
    }
  }
}
