import {
  Config,
  Field,
  Sealed,
  Secret,
  TransportInsecureConfig,
  type TransportInsecure,
} from '@leyyo/core';
import type { SearchOptions } from '@leyyo/search';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `SearchMeiliConfig`, its token in `.configure(...)`. */
export const SEARCH_MEILI_CONFIG = FQN.of('SearchMeiliConfig');

/**
 * The options of a Meilisearch engine. The other options of the client (its own request timeout,
 * `requestInit` with headers, a custom HTTP client, the wait of tasks) go to `.native(...)`.
 */
export interface SearchMeiliOptions extends SearchOptions {
  /** The address of the server, e.g. `http://localhost:7700`. */
  readonly url: string;
  /** The API key (or the master key); missing for a server without one. */
  readonly apiKey?: string | undefined;
  /**
   * The exception from the transport policy of `@leyyo/core` (common-1660): off loopback the `url`
   * is `https://` unless the engine has `insecure: { reason }`. The reason is required in `staging`
   * and `production`.
   */
  readonly insecure?: TransportInsecure | undefined;
}

/**
 * The config of a Meilisearch engine, `SEARCH_MEILI_*`, read only when an engine uses it
 * (`.configure(SEARCH_MEILI_CONFIG)`). The Meilisearch client reads no environment variable, so
 * there are no aliases.
 */
@Config(SEARCH_MEILI_CONFIG, { prefix: 'SEARCH_MEILI', onDemand: true })
export class SearchMeiliConfig implements SearchMeiliOptions {
  /** `SEARCH_MEILI_URL`: the address of the server. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  url!: string;
  /** `SEARCH_MEILI_API_KEY`: the API key; missing for a server without one. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  apiKey: string | undefined;
  /** `SEARCH_MEILI_TIMEOUT_MS`: how long a call may take; 5 minutes when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /**
   * `SEARCH_MEILI_EAGER`: the engine opens at start; off when missing (it opens on its first call).
   * `SEARCH_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
  /** `SEARCH_MEILI_INSECURE_REASON`: the exception from the transport policy, with its reason. */
  @Field(TransportInsecureConfig)
  @Sealed()
  insecure!: TransportInsecureConfig;
}
