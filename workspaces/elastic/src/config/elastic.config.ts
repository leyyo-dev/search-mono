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

/** The FQN of `SearchElasticConfig`, its token in `.configure(...)`. */
export const SEARCH_ELASTIC_CONFIG = FQN.of('SearchElasticConfig');

/**
 * The options of an Elasticsearch engine. The other options of the client (TLS, its own request
 * timeout and retries, headers, sniffing, the connection pool) go to `.native(...)`.
 */
export interface SearchElasticOptions extends SearchOptions {
  /** The addresses of the nodes, e.g. `http://localhost:9200`; the endpoint of Elastic Cloud too. */
  readonly nodes: readonly string[];
  /** The API key (its encoded form); wins over `username`. */
  readonly apiKey?: string | undefined;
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
 * The config of an Elasticsearch engine, `SEARCH_ELASTIC_*`, read only when an engine uses it
 * (`.configure(SEARCH_ELASTIC_CONFIG)`). The Elasticsearch client reads no environment variable
 * for its connection, so there are no aliases.
 */
@Config(SEARCH_ELASTIC_CONFIG, { prefix: 'SEARCH_ELASTIC', onDemand: true })
export class SearchElasticConfig implements SearchElasticOptions {
  /** `SEARCH_ELASTIC_NODES`: the addresses of the nodes, separated by `;`. */
  @Field('List<leyyo.core.PlainText>')
  @Sealed()
  nodes!: string[];
  /** `SEARCH_ELASTIC_API_KEY`: the API key; wins over the user. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  apiKey: string | undefined;
  /** `SEARCH_ELASTIC_USERNAME`: the user of Basic auth; missing without security. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  username: string | undefined;
  /** `SEARCH_ELASTIC_PASSWORD`: the password of the user. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  password: string | undefined;
  /** `SEARCH_ELASTIC_TIMEOUT_MS`: how long a call may take; 5 minutes when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /**
   * `SEARCH_ELASTIC_EAGER`: the engine opens at start; off when missing (it opens on its first call).
   * `SEARCH_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
  /** `SEARCH_ELASTIC_INSECURE_REASON`: the exception from the transport policy, with its reason. */
  @Field(TransportInsecureConfig)
  @Sealed()
  insecure!: TransportInsecureConfig;
}
