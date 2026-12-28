import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `SearchMigrateConfig`. */
export const SEARCH_MIGRATE_CONFIG = FQN.of('SearchMigrateConfig');

/** The FQN of `SearchSeedConfig`. */
export const SEARCH_SEED_CONFIG = FQN.of('SearchSeedConfig');

/** Whether the migrations of the search engines run at start, `SEARCH_MIGRATE_*`. */
@Config(SEARCH_MIGRATE_CONFIG, { prefix: 'SEARCH_MIGRATE' })
export class SearchMigrateConfig {
  /**
   * `SEARCH_MIGRATE_ON_START` (`leyyo start --migrate`): applies the pending migrations of every
   * attached search engine at bootstrap, once it is open and before anything serves.
   */
  @Field('boolean')
  onStart = false;

  /**
   * `SEARCH_MIGRATE_SHOULD_CHECK`: with `onStart` off, reads the history of every attached
   * engine that has migrations at bootstrap, without the lock, and warns of a step the history has
   * and the code does not (a pod of an older image on a newer schema). It opens such a engine at
   * start; turn it off where a engine must stay closed until its first call.
   */
  @Field('boolean')
  shouldCheck = true;

  /**
   * `SEARCH_MIGRATE_SERVICE`: the application's name in the histories; `systemInfo.serviceName` of
   * `@leyyo/core` (the package name without its scope) when missing. Two applications that share
   * an engine keep a history each; set it to one name where a job of its own package runs the
   * migrations of another application, or to the old name when the package is renamed.
   */
  @Field('string | undefined')
  service?: string;
}

/** Whether the seeds of the search engines run at start, `SEARCH_SEED_*`. */
@Config(SEARCH_SEED_CONFIG, { prefix: 'SEARCH_SEED' })
export class SearchSeedConfig {
  /**
   * `SEARCH_SEED_ON_START` (`leyyo start --seed`): applies the pending seeds of `DEPLOY_ENV` on
   * every attached search engine at the end of bootstrap, after the migrations, before anything
   * serves.
   */
  @Field('boolean')
  onStart = false;
}
