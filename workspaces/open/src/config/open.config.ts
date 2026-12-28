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

/** The FQN of `SearchOpenConfig`, its token in `.configure(...)`. */
export const SEARCH_OPEN_CONFIG = FQN.of('SearchOpenConfig');

/**
 * The options of an OpenSearch engine. The other options of the client (TLS, its own request
 * timeout and retries, headers, sniffing, the AWS SigV4 signer) go to `.native(...)`.
 */
export interface SearchOpenOptions extends SearchOptions {
  /** The addresses of the nodes, e.g. `http://localhost:9200`, or the endpoint of a cloud domain. */
  readonly nodes: readonly string[];
  /** The user of Basic auth, with `password`; missing without security. */
  readonly username?: string | undefined;
  /** The password of `username`. */
  readonly password?: string | undefined;
  /**
   * The exception from the transport policy of `@leyyo/core` (common-1660): off loopback every node
   * is `https://` with the certificate verified unless the engine has `insecure: { reason }`. The
   * reason is required in `staging` and `production`.
   */
  readonly insecure?: TransportInsecure | undefined;
}

/**
 * The config of an OpenSearch engine, `SEARCH_OPEN_*`, read only when an engine uses it
 * (`.configure(SEARCH_OPEN_CONFIG)`). The OpenSearch client reads no environment variable
 * for its connection, so there are no aliases.
 */
@Config(SEARCH_OPEN_CONFIG, { prefix: 'SEARCH_OPEN', onDemand: true })
export class SearchOpenConfig implements SearchOpenOptions {
  /** `SEARCH_OPEN_NODES`: the addresses of the nodes, separated by `;`. */
  @Field('List<leyyo.core.PlainText>')
  @Sealed()
  nodes!: string[];
  /** `SEARCH_OPEN_USERNAME`: the user of Basic auth; missing without security. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  username: string | undefined;
  /** `SEARCH_OPEN_PASSWORD`: the password of the user. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  password: string | undefined;
  /** `SEARCH_OPEN_TIMEOUT_MS`: how long a call may take; 5 minutes when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /**
   * `SEARCH_OPEN_EAGER`: the engine opens at start; off when missing (it opens on its first call).
   * `SEARCH_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
  /** `SEARCH_OPEN_INSECURE_REASON`: the exception from the transport policy, with its reason. */
  @Field(TransportInsecureConfig)
  @Sealed()
  insecure!: TransportInsecureConfig;
}
