import { Config, Field, Sealed } from '@leyyo/core';
import { DocumentCouchbaseConfig, type DocumentCouchbaseOptions } from '@leyyo/document-couchbase';
import type { SearchOptions } from '@leyyo/search';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `SearchCouchbaseConfig`, its token in `.configure(...)`. */
export const SEARCH_COUCHBASE_CONFIG = FQN.of('SearchCouchbaseConfig');

/**
 * The options of a Couchbase search engine: those of the store of `@leyyo/document-couchbase` it
 * runs on (`url`, `username`, `password`, `bucket`, `scope`; the indexes live in that bucket and
 * scope), and how long it waits for the Search service.
 */
export interface SearchCouchbaseOptions extends DocumentCouchbaseOptions, SearchOptions {
  /**
   * How long making or changing an index waits for its search index to answer, and a write for
   * the search index to take it in; 60 s when missing.
   */
  readonly waitMs?: number | undefined;
  /**
   * The start of the name of every collection and search index of the engine (`search_products`),
   * so an index never takes the name of a collection of the application; `search_` when missing,
   * `''` for none.
   */
  readonly prefix?: string | undefined;
}

/**
 * The config of a Couchbase search engine, `SEARCH_COUCHBASE_*`, read only when an engine uses it
 * (`.configure(SEARCH_COUCHBASE_CONFIG)`). It is `DocumentCouchbaseConfig` under its own prefix: a
 * key that is not set falls back to `DOCUMENT_COUCHBASE_*`, except the password, which is a secret
 * (`SEARCH_COUCHBASE_PASSWORD` is set on its own).
 */
@Config(SEARCH_COUCHBASE_CONFIG, {
  prefix: 'SEARCH_COUCHBASE',
  onDemand: true,
  fallback: 'DOCUMENT_COUCHBASE',
})
export class SearchCouchbaseConfig
  extends DocumentCouchbaseConfig
  implements SearchCouchbaseOptions
{
  /** `SEARCH_COUCHBASE_WAIT_MS`: how long the engine waits for the Search service; 60 s when missing. */
  @Field('leyyo.core.Integer | undefined')
  waitMs: number | undefined;
  /** `SEARCH_COUCHBASE_PREFIX`: the start of the name of every collection; `search_` when missing. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  prefix: string | undefined;
  /** `SEARCH_COUCHBASE_TIMEOUT_MS`: how long a call may take; 5 minutes when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /**
   * `SEARCH_COUCHBASE_EAGER`: the engine opens at start; off when missing (it opens on its first call).
   * `SEARCH_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  override eager: boolean | undefined = undefined;
}
