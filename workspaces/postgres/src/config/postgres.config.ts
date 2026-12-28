import { Config, Field, Sealed } from '@leyyo/core';
import type { SearchOptions } from '@leyyo/search';
import { SqlPostgresConfig, type SqlPostgresOptions } from '@leyyo/sql-postgres';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `SearchPostgresConfig`, its token in `.configure(...)`. */
export const SEARCH_POSTGRES_CONFIG = FQN.of('SearchPostgresConfig');

/**
 * The options of a PostgreSQL search engine: those of the connection of `@leyyo/sql-postgres` it
 * runs on, and where its index tables are.
 */
export interface SearchPostgresOptions extends SqlPostgresOptions, SearchOptions {
  /** The schema of the index tables; `public` when missing. */
  readonly schema?: string | undefined;
  /**
   * The start of the name of every table of the engine (`search_products`), so an index never
   * takes the name of a table of the application; `search_` when missing, `''` for none.
   */
  readonly prefix?: string | undefined;
}

/**
 * The config of a PostgreSQL search engine, `SEARCH_POSTGRES_*`, read only when an engine uses it
 * (`.configure(SEARCH_POSTGRES_CONFIG)`). It is `SqlPostgresConfig` under its own prefix: a key that
 * is not set falls back to `SQL_POSTGRES_*` (after pg's own aliases), except the password, which is
 * a secret (`SEARCH_POSTGRES_PASSWORD` is set on its own).
 */
@Config(SEARCH_POSTGRES_CONFIG, {
  prefix: 'SEARCH_POSTGRES',
  onDemand: true,
  fallback: 'SQL_POSTGRES',
})
export class SearchPostgresConfig extends SqlPostgresConfig implements SearchPostgresOptions {
  /** `SEARCH_POSTGRES_SCHEMA`: the schema of the index tables; `public` when missing. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  schema: string | undefined;
  /** `SEARCH_POSTGRES_PREFIX`: the start of the name of every table; `search_` when missing. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  prefix: string | undefined;
  /** `SEARCH_POSTGRES_TIMEOUT_MS`: how long a call may take; 5 minutes when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /**
   * `SEARCH_POSTGRES_EAGER`: the engine opens at start; off when missing (it opens on its first call).
   * `SEARCH_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  override eager: boolean | undefined = undefined;
}
