import {
  config,
  connections,
  DeveloperError,
  developerWarnings,
  Injectable,
  logger,
  OnBootstrap,
  OnShutdown,
  OnVerify,
  tasks,
  testResets,
} from '@leyyo/core';
import { SearchHost, searches, type SearchBase } from '@leyyo/search';
import { migrateHooks, migrateRunner, type MigrateKind } from '@leyyo/migrate';
import { searchArea } from './area.ts';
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
 * migrations before the seeds, retried with backoff until they succeed. It remembers which engines
 * had their pass: an engine attached after one (inside a bootstrap hook that runs after
 * `SearchMigrateHost`, or a ready hook) gets its steps in the next, its migrations always before
 * its seeds (record-39).
 */
class SearchStartRuns {
  /** The engines whose migrations ran (or wait for its return), or were checked, in this start. */
  private readonly _migrated = new Set<SearchBase>();
  /** The engines whose seeds ran, or wait for its return, in this start. */
  private readonly _seeded = new Set<SearchBase>();

  /** The engines that wait for their return, by name, with the kinds of steps still to run. */
  private readonly _waiting = new Map<
    string,
    { readonly kinds: Set<MigrateKind>; readonly off: () => void }
  >();

  /** Whether the last pass of the start ran: nothing runs by itself from then on. */
  private _isFinished = false;

  /**
   * Forgets the engines that wait, which engines had their steps and that a start ended; a start
   * begins with it.
   */
  reset(): void {
    this.stop();
    this._migrated.clear();
    this._seeded.clear();
    this._isFinished = false;
  }

  /**
   * Asks the pool to tell of every engine attached from now on (`observe` of its watch): one
   * attached once the start ended (`finish`) gets no steps, and is warned of once
   * (`leyyo.search.migrate.late.source`). `SearchHost` ends it as it stops.
   */
  watchLate(): void {
    searches.$leyyo.watch.observe(this._warnLate, (e) => {
      log.error('The warning of a search engine attached after the start failed', e);
    });
  }

  /** The last pass of the start ran: an engine attached from now on gets no steps. */
  finish(): void {
    this._isFinished = true;
  }

  /**
   * Says once per engine that one attached while the application runs got none of the steps the
   * start gives; nothing is run and nothing is opened for it. A field, so the same function
   * observes once however often the host starts.
   */
  private readonly _warnLate = (engine: SearchBase): void => {
    if (!this._isFinished) {
      // Attached during the start: the next pass takes it.
      return;
    }
    const skipped = [
      ...(config.get(SearchMigrateConfig).onStart ? ['migrations'] : []),
      ...(config.get(SearchSeedConfig).onStart ? ['seeds'] : []),
    ];
    if (skipped.length === 0) {
      // Nothing runs at start either (the check of the history alone is not worth a warning).
      return;
    }
    developerWarnings.warn(
      'leyyo.search.migrate.late.source',
      `The search engine ${engine.name} (${engine.tech}) was attached after the start: its ${skipped.join(' and ')} did not run`,
      {
        engine: engine.name,
        driver: engine.tech,
        skipped,
        hint: 'The steps of the start (SEARCH_MIGRATE_ON_START, SEARCH_SEED_ON_START) run for the engines attached before the start ended; one attached while the application runs gets none, and nothing counted its pending steps: that needs its history, so an open engine.',
        fix: `Call await searchMigrate.migrate(['--${engine.tech}', '${engine.name}']) (and searchMigrate.seed with the same arguments) after the attach, or attach the engine in a bootstrap or ready hook, where the start runs them.`,
      },
    );
  };

  /**
   * Opens the attached engines that had no pass yet and applies their pending migrations, when
   * `SEARCH_MIGRATE_ON_START` is on; checks them against the history otherwise
   * (`SEARCH_MIGRATE_SHOULD_CHECK`).
   * @throws {BaseError} the error of a required engine or of a failing step, which stops the start.
   */
  async migrate(): Promise<void> {
    const list = searches.list().filter((e) => !this._migrated.has(e));
    if (list.length === 0) {
      return;
    }
    const options = config.get(SearchMigrateConfig);
    if (options.onStart) {
      await this._openAll(list);
      await this._run('migration', list);
    } else if (options.shouldCheck) {
      await migrateRunner.check({ ...searchArea, connections: () => list }, 'migration');
    }
    list.forEach((e) => this._migrated.add(e));
  }

  /**
   * Applies the pending seeds of the attached engines that had no pass yet, when
   * `SEARCH_SEED_ON_START` is on; their migrations first.
   * @throws {BaseError} the error of a required engine or of a failing step, which stops the start.
   */
  async seed(): Promise<void> {
    // An engine attached since the migrations ran is migrated before it is seeded.
    await this.migrate();
    if (!config.get(SearchSeedConfig).onStart) {
      return;
    }
    const list = searches.list().filter((e) => !this._seeded.has(e));
    if (list.length === 0) {
      return;
    }
    await this._run('seed', list);
    list.forEach((e) => this._seeded.add(e));
  }

  /**
   * Runs the steps of a kind on the engines that have some, one engine after another.
   * @throws {BaseError} the error of a required engine or of a failing step, which stops the start.
   */
  private async _run(kind: MigrateKind, list: readonly SearchBase[]): Promise<void> {
    for (const engine of list) {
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

  /**
   * Opens the engines at start, as an eager one opens: a required one that fails stops the
   * start; an optional one is marked down and tried again in the background by `connections`.
   */
  private async _openAll(list: readonly SearchBase[]): Promise<void> {
    await Promise.all(
      list.map(async (engine) => {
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

  /** Runs the steps of a kind of one engine; nothing for an engine without steps of the kind. */
  private async _runOn(engine: SearchBase, kind: MigrateKind): Promise<void> {
    await migrateRunner.run({ ...searchArea, connections: () => [engine] }, kind);
  }
}

/** The steps of each engine at start, and the engines that wait for their return. */
const searchStartRuns = new SearchStartRuns();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.search-migrate.searchStartRuns', () => {
  searchStartRuns.reset();
});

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
    searchStartRuns.reset();
    if (tasks.isTask) {
      return;
    }
    searchStartRuns.watchLate();
    await searchStartRuns.migrate();
  }

  /**
   * Does the same for the engines attached inside a ready hook, after every ready hook; a failing
   * one stops the start, as at bootstrap.
   * @throws {BaseError} the errors of `migrate`.
   */
  @OnVerify({ after: [SearchHost], timeoutMs: MAX_TIMER_MS })
  async migrateLate(): Promise<void> {
    await searchStartRuns.migrate();
  }

  /** Forgets the engines that wait for their return, before `SearchHost` closes them. */
  @OnShutdown({ before: [SearchHost] })
  stop(): void {
    searchStartRuns.stop();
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
    if (!tasks.isTask) {
      await searchStartRuns.seed();
    }
  }

  /**
   * Applies the pending seeds of the engines attached inside a ready hook, after their
   * migrations; a failing one stops the start.
   * @throws {BaseError} the errors of `seed`.
   */
  @OnVerify({ after: [SearchMigrateHost], timeoutMs: MAX_TIMER_MS })
  async seedLate(): Promise<void> {
    await searchStartRuns.seed();
    // The last pass: an engine attached from here on is warned of, never migrated.
    searchStartRuns.finish();
  }
}
