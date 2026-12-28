import { Config, Field, Sealed } from '@leyyo/core';
import { DocumentMongodbConfig, type DocumentMongodbOptions } from '@leyyo/document-mongodb';
import type { SearchOptions } from '@leyyo/search';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `SearchMongoConfig`, its token in `.configure(...)`. */
export const SEARCH_MONGO_CONFIG = FQN.of('SearchMongoConfig');

/**
 * The options of a MongoDB search engine: those of the store of `@leyyo/document-mongodb` it runs
 * on, and how long it waits for Atlas Search.
 */
export interface SearchMongoOptions extends DocumentMongodbOptions, SearchOptions {
  /**
   * How long making or changing an index waits for its search index to be ready, and a write for
   * the search index to show it; 60 s when missing.
   */
  readonly indexWaitMs?: number | undefined;
  /**
   * The start of the name of every collection of the engine (`search_products`), so an index never
   * takes the name of a collection of the application; `search_` when missing, `''` for none.
   */
  readonly prefix?: string | undefined;
}

/**
 * The config of a MongoDB search engine, `SEARCH_MONGO_*`, read only when an engine uses it
 * (`.configure(SEARCH_MONGO_CONFIG)`). It is `DocumentMongodbConfig` under its own prefix: a key that
 * is not set falls back to `DOCUMENT_MONGODB_*`, except the URL and the password, which are secrets
 * (`SEARCH_MONGO_URL` is set on its own).
 */
@Config(SEARCH_MONGO_CONFIG, {
  prefix: 'SEARCH_MONGO',
  onDemand: true,
  fallback: 'DOCUMENT_MONGODB',
})
export class SearchMongoConfig extends DocumentMongodbConfig implements SearchMongoOptions {
  /** `SEARCH_MONGO_INDEX_WAIT_MS`: how long the engine waits for Atlas Search; 60 s when missing. */
  @Field('leyyo.core.Integer | undefined')
  indexWaitMs: number | undefined;
  /** `SEARCH_MONGO_PREFIX`: the start of the name of every collection; `search_` when missing. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  prefix: string | undefined;
  /** `SEARCH_MONGO_TIMEOUT_MS`: how long a call may take; 5 minutes when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /**
   * `SEARCH_MONGO_EAGER`: the engine opens at start; off when missing (it opens on its first call).
   * `SEARCH_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  override eager: boolean | undefined = undefined;
}
