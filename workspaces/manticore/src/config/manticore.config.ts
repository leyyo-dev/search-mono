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

/** The FQN of `SearchManticoreConfig`, its token in `.configure(...)`. */
export const SEARCH_MANTICORE_CONFIG = FQN.of('SearchManticoreConfig');

/**
 * The options of a Manticore Search engine. The other options of the HTTP client (its own
 * timeout, headers) go to `.native(...)`.
 */
export interface SearchManticoreOptions extends SearchOptions {
  /** The address of the HTTP endpoint of the server, e.g. `http://localhost:9308`. */
  readonly url: string;
  /** The user of Basic auth, when the server takes one; with `password`. */
  readonly username?: string | undefined;
  /** The password of `username`. */
  readonly password?: string | undefined;
  /** The bearer token, when the server takes one; or `username` and `password`. */
  readonly token?: string | undefined;
  /**
   * The exception from the transport policy of `@leyyo/core` (common-1660): off loopback the `url`
   * is `https://` unless the engine has `insecure: { reason }`. The reason is required in `staging`
   * and `production`.
   */
  readonly insecure?: TransportInsecure | undefined;
}

/**
 * The config of a Manticore Search engine, `SEARCH_MANTICORE_*`, read only when an engine uses it
 * (`.configure(SEARCH_MANTICORE_CONFIG)`). The Manticore client reads no environment variable, so
 * there are no aliases.
 */
@Config(SEARCH_MANTICORE_CONFIG, { prefix: 'SEARCH_MANTICORE', onDemand: true })
export class SearchManticoreConfig implements SearchManticoreOptions {
  /** `SEARCH_MANTICORE_URL`: the address of the HTTP endpoint. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  url!: string;
  /** `SEARCH_MANTICORE_USERNAME`: the user of Basic auth; missing without auth. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  username: string | undefined;
  /** `SEARCH_MANTICORE_PASSWORD`: the password of the user. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  password: string | undefined;
  /** `SEARCH_MANTICORE_TOKEN`: the bearer token; missing without auth. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  token: string | undefined;
  /** `SEARCH_MANTICORE_TIMEOUT_MS`: how long a call may take; 5 minutes when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /**
   * `SEARCH_MANTICORE_EAGER`: the engine opens at start; off when missing (it opens on its first call).
   * `SEARCH_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
  /** `SEARCH_MANTICORE_INSECURE_REASON`: the exception from the transport policy, with its reason. */
  @Field(TransportInsecureConfig)
  @Sealed()
  insecure!: TransportInsecureConfig;
}
