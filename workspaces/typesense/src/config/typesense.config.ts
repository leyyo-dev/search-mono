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

/** The FQN of `SearchTypesenseConfig`, its token in `.configure(...)`. */
export const SEARCH_TYPESENSE_CONFIG = FQN.of('SearchTypesenseConfig');

/**
 * The options of a Typesense engine. The other options of the client (the nearest node, its own
 * timeouts and retries, headers, HTTP agents, the log level) go to `.native(...)`.
 */
export interface SearchTypesenseOptions extends SearchOptions {
  /** The addresses of the nodes of the cluster, e.g. `http://localhost:8108`. */
  readonly nodes: readonly string[];
  /** The API key; every Typesense server takes one. */
  readonly apiKey: string;
  /**
   * The exception from the transport policy of `@leyyo/core` (common-1660): off loopback every node
   * is `https://` with the certificate verified unless the engine has `insecure: { reason }`. The
   * reason is required in `staging` and `production`.
   */
  readonly insecure?: TransportInsecure | undefined;
}

/**
 * The config of a Typesense engine, `SEARCH_TYPESENSE_*`, read only when an engine uses it
 * (`.configure(SEARCH_TYPESENSE_CONFIG)`). The Typesense client reads no environment variable, so
 * there are no aliases.
 */
@Config(SEARCH_TYPESENSE_CONFIG, { prefix: 'SEARCH_TYPESENSE', onDemand: true })
export class SearchTypesenseConfig implements SearchTypesenseOptions {
  /** `SEARCH_TYPESENSE_NODES`: the addresses of the nodes, separated by `;`. */
  @Field('List<leyyo.core.PlainText>')
  @Sealed()
  nodes!: string[];
  /** `SEARCH_TYPESENSE_API_KEY`: the API key. */
  @Field('leyyo.core.PlainText')
  @Secret()
  @Sealed()
  apiKey!: string;
  /** `SEARCH_TYPESENSE_TIMEOUT_MS`: how long a call may take; 5 minutes when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /**
   * `SEARCH_TYPESENSE_EAGER`: the engine opens at start; off when missing (it opens on its first call).
   * `SEARCH_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
  /** `SEARCH_TYPESENSE_INSECURE_REASON`: the exception from the transport policy, with its reason. */
  @Field(TransportInsecureConfig)
  @Sealed()
  insecure!: TransportInsecureConfig;
}
