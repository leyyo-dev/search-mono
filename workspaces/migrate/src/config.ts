import { Config, Field } from '@leyyo/core';

/** The FQN of `SearchMigrateConfig`. */
export const SEARCH_MIGRATE_CONFIG = 'leyyo.search.migrate.SearchMigrateConfig';

/** The FQN of `SearchSeedConfig`. */
export const SEARCH_SEED_CONFIG = 'leyyo.search.migrate.SearchSeedConfig';

/** Whether the migrations of the search engines run at start, `SEARCH_MIGRATE_*`. */
@Config(SEARCH_MIGRATE_CONFIG, { prefix: 'SEARCH_MIGRATE' })
export class SearchMigrateConfig {
  /**
   * `SEARCH_MIGRATE_ON_START` (`leyyo start --migrate`): applies the pending migrations of every
   * attached search engine at bootstrap, once it is open and before anything serves.
   */
  @Field('boolean')
  onStart = false;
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
