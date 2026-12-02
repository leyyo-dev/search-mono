import {
  createStepBooks,
  migrateRunner,
  type MigrateArea,
  type MigrateReport,
} from '@leyyo/migrate';
import { searches, type SearchBase } from '@leyyo/search';
import { SearchMigrateTarget } from './migrate-target.ts';

const books = createStepBooks<SearchBase>('search');

/**
 * The migrations of the search engines, written in code:
 * `searchMigrations.define({ connection, version, name, up })`: indexes, their fields and
 * settings, a reindex into a new index and the switch of an alias.
 */
export const searchMigrations = books.migrations;

/**
 * The seeds of the search engines, written in code:
 * `searchSeeds.define({ connection, environments, version, name, run })`.
 */
export const searchSeeds = books.seeds;

/**
 * The search area of `@leyyo/migrate`: the attached engines of `@leyyo/search` and their steps in
 * code (an engine has no files of statements), under the lock of `migrateLock` per engine, or
 * from one task on an engine without records.
 */
export const searchArea: MigrateArea<SearchBase, SearchBase> = {
  area: 'search',
  migrations: searchMigrations,
  seeds: searchSeeds,
  /** The attached search engines. */
  connections: () => searches.list(),
  /** The target of an engine: its lock, its history and how a step runs. */
  target: (engine) => new SearchMigrateTarget(engine),
};

/** Runs the migrations and the seeds of the attached search engines. */
export interface SearchMigrate {
  /**
   * Applies the pending migrations: of the engines `args` names (`--<tech> [name]`, repeated; the
   * name `main` when it is left out), or of every attached engine that has migrations.
   * @throws {DeveloperError} the developer errors of `migrateRunner.run` of `@leyyo/migrate`,
   * `leyyo.search.migrate.task-only` on an engine without records outside a task.
   * @throws {MigrateLockTimeoutError} when another process held an engine's lock too long.
   * @throws {BaseError} the error of a failing step; the steps before it stay applied.
   */
  migrate(args?: readonly string[]): Promise<readonly MigrateReport[]>;
  /**
   * Applies the pending seeds of `DEPLOY_ENV`, selected as `migrate` selects.
   * @throws {DeveloperError} the developer errors of `migrate`.
   * @throws {BaseError} the error of a failing step; the steps before it stay applied.
   */
  seed(args?: readonly string[]): Promise<readonly MigrateReport[]>;
}

class SearchMigrateImpl implements SearchMigrate {
  migrate(args: readonly string[] = []): Promise<readonly MigrateReport[]> {
    return migrateRunner.run(searchArea, 'migration', args);
  }

  seed(args: readonly string[] = []): Promise<readonly MigrateReport[]> {
    return migrateRunner.run(searchArea, 'seed', args);
  }
}

/** The migrations and the seeds of the attached search engines. */
export const searchMigrate: SearchMigrate = new SearchMigrateImpl();

// `leyyo run search.migrate` and `leyyo run search.seed` (`leyyo migrate search`).
migrateRunner.defineTasks(searchArea);
