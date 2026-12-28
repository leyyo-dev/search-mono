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

/** The FQN of `SearchSolrConfig`, its token in `.configure(...)`. */
export const SEARCH_SOLR_CONFIG = FQN.of('SearchSolrConfig');

/**
 * The options of a Solr engine. Credentials read late (a token or Basic credentials given by a
 * function) and headers of every request go to `.native(...)`.
 */
export interface SearchSolrOptions extends SearchOptions {
  /** The address of Solr, with its context path, e.g. `http://localhost:8983/solr`. */
  readonly url: string;
  /** The user of Basic auth, when Solr takes one; with `password`. */
  readonly username?: string | undefined;
  /** The password of `username`. */
  readonly password?: string | undefined;
  /** The bearer token, when Solr takes one; or `username` and `password`. */
  readonly token?: string | undefined;
  /**
   * The exception from the transport policy of `@leyyo/core` (common-1660): off loopback the `url`
   * is `https://` (checked by the `HttpClient` of `@leyyo/http` when the engine opens) unless the
   * engine has `insecure: { reason }`. The reason is required in `staging` and `production`.
   */
  readonly insecure?: TransportInsecure | undefined;
}

/**
 * The config of a Solr engine, `SEARCH_SOLR_*`, read only when an engine uses it
 * (`.configure(SEARCH_SOLR_CONFIG)`). The driver talks to Solr through `HttpClient`, which reads no
 * environment variable of Solr, so there are no aliases.
 */
@Config(SEARCH_SOLR_CONFIG, { prefix: 'SEARCH_SOLR', onDemand: true })
export class SearchSolrConfig implements SearchSolrOptions {
  /** `SEARCH_SOLR_URL`: the address of Solr, with its context path. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  url!: string;
  /** `SEARCH_SOLR_USERNAME`: the user of Basic auth; missing without auth. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  username: string | undefined;
  /** `SEARCH_SOLR_PASSWORD`: the password of the user. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  password: string | undefined;
  /** `SEARCH_SOLR_TOKEN`: the bearer token; missing without auth. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  token: string | undefined;
  /** `SEARCH_SOLR_TIMEOUT_MS`: how long a call (and each request) may take; 5 minutes when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /**
   * `SEARCH_SOLR_EAGER`: the engine opens at start; off when missing (it opens on its first call).
   * `SEARCH_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
  /** `SEARCH_SOLR_INSECURE_REASON`: the exception from the transport policy, with its reason. */
  @Field(TransportInsecureConfig)
  @Sealed()
  insecure!: TransportInsecureConfig;
}
