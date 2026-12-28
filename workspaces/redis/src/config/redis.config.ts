import { Config, Field, Sealed } from '@leyyo/core';
import { CacheRedisConfig, type CacheRedisOptions } from '@leyyo/cache-redis';
import type { SearchOptions } from '@leyyo/search';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `SearchRedisConfig`, its token in `.configure(...)`. */
export const SEARCH_REDIS_CONFIG = FQN.of('SearchRedisConfig');

/** How long a command of the engine may wait for its answer: a search may take longer than a cache read. */
export const SEARCH_REDIS_COMMAND_TIMEOUT_MS = 10_000;

/**
 * The options of a Redis search engine: those of the connection of `@leyyo/cache-redis` it runs on
 * (`url`, `prefix`; the keys of the engine use `keyPrefix` instead), and the start of its keys.
 */
export interface SearchRedisOptions extends CacheRedisOptions, SearchOptions {
  /** The start of every key and index of the engine; `search:` when missing. */
  readonly keyPrefix?: string | undefined;
  /** The longest wait for the answer of one command; 10 s when missing, `0` for no limit. */
  readonly commandTimeoutMs?: number;
}

/**
 * The config of a Redis search engine, `SEARCH_REDIS_*`, read only when an engine uses it
 * (`.configure(SEARCH_REDIS_CONFIG)`). It is `CacheRedisConfig` under its own prefix: a key that is
 * not set falls back to `CACHE_REDIS_*`, except the URL, which is a secret (`SEARCH_REDIS_URL` is
 * set on its own).
 */
@Config(SEARCH_REDIS_CONFIG, {
  prefix: 'SEARCH_REDIS',
  onDemand: true,
  fallback: 'CACHE_REDIS',
})
export class SearchRedisConfig extends CacheRedisConfig implements SearchRedisOptions {
  /** `SEARCH_REDIS_KEY_PREFIX`: the start of every key and index; `search:` when missing. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  keyPrefix: string | undefined;
  /**
   * `SEARCH_REDIS_COMMAND_TIMEOUT_MS`: the longest wait for the answer of one command, 10000 by
   * default; `0` waits as long as the call may take. Dropping an index has only that limit.
   */
  @Field('leyyo.core.Integer')
  override commandTimeoutMs = SEARCH_REDIS_COMMAND_TIMEOUT_MS;
  /** `SEARCH_REDIS_TIMEOUT_MS`: how long a call may take; 5 minutes when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /**
   * `SEARCH_REDIS_EAGER`: the engine opens at start; off when missing (it opens on its first call).
   * `SEARCH_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  override eager: boolean | undefined = undefined;
}
