import { Config, Field, Sealed, Secret } from '@leyyo/core';
import type { SearchOptions } from '@leyyo/search';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `SearchAlgoliaConfig`, its token in `.configure(...)`. */
export const SEARCH_ALGOLIA_CONFIG = FQN.of('SearchAlgoliaConfig');

/**
 * The options of an Algolia engine: the application and its key. The options of the client
 * (timeouts, hosts, a requester of its own) go to `.native(...)`.
 */
export interface SearchAlgoliaOptions extends SearchOptions {
  /** The id of the Algolia application. */
  readonly appId: string;
  /** An API key with the rights to search, write, list, change settings of and delete indexes. */
  readonly apiKey: string;
}

/**
 * The config of an Algolia engine, `SEARCH_ALGOLIA_*`, read only when an engine uses it
 * (`.configure(SEARCH_ALGOLIA_CONFIG)`). The Algolia client reads no environment variable of its
 * own, so there are no aliases.
 */
@Config(SEARCH_ALGOLIA_CONFIG, { prefix: 'SEARCH_ALGOLIA', onDemand: true })
export class SearchAlgoliaConfig implements SearchAlgoliaOptions {
  /** `SEARCH_ALGOLIA_APP_ID`: the id of the Algolia application. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  appId!: string;
  /** `SEARCH_ALGOLIA_API_KEY`: the API key. */
  @Field('leyyo.core.PlainText')
  @Secret()
  @Sealed()
  apiKey!: string;
  /** `SEARCH_ALGOLIA_TIMEOUT_MS`: how long a call may take; 5 minutes when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /**
   * `SEARCH_ALGOLIA_EAGER`: the engine opens at start; off when missing (it opens on its first call).
   * `SEARCH_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
}
