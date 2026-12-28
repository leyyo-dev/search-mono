import type { SearchIndexClient } from '@azure/search-documents';
import {
  Config,
  Field,
  Sealed,
  Secret,
  TransportInsecureConfig,
  type TransportInsecure,
} from '@leyyo/core';
import { azureCredentials, type AzureCredentialsOptions } from '@leyyo/cloud-azure';
import type { SearchOptions } from '@leyyo/search';
import { FQN } from '../leyyo/namespace.ts';

/** A credential of the Azure SDK: a key credential or a token credential. */
export type SearchAzureCredential = ConstructorParameters<typeof SearchIndexClient>[1];

/** The FQN of `SearchAzureConfig`, its token in `.configure(...)`. */
export const SEARCH_AZURE_CONFIG = FQN.of('SearchAzureConfig');

/**
 * The options of an Azure AI Search engine as its config carries them: the service, its admin key
 * or the Entra ID credentials of `@leyyo/cloud-azure` (`DefaultAzureCredential` without either). A
 * credential object comes only from code (`SearchAzureOptions`).
 */
export interface SearchAzureConf extends SearchOptions, AzureCredentialsOptions {
  /** The endpoint of the search service: `https://<service>.search.windows.net`. */
  readonly endpoint: string;
  /** An admin key of the service; or `credential`, or the Entra ID options. */
  readonly apiKey?: string | undefined;
  /**
   * The exception from the transport policy of `@leyyo/core` (common-1660): off loopback the
   * `endpoint` is `https://` unless the engine has `insecure: { reason }` (`allowInsecureConnection`
   * of `.native(...)` alone lets an `http://` endpoint through only on loopback). The reason is
   * required in `staging` and `production`.
   */
  readonly insecure?: TransportInsecure | undefined;
}

/** The options of an Azure AI Search engine: those of the config and a credential object. */
export interface SearchAzureOptions extends SearchAzureConf {
  /**
   * Instead of `apiKey`: a token credential of `@azure/identity` with the roles Search Service
   * Contributor and Search Index Data Contributor, or a key credential.
   */
  readonly credential?: SearchAzureCredential | undefined;
}

/**
 * The config of an Azure AI Search engine, `SEARCH_AZURE_*`, read only when an engine uses it
 * (`.configure(SEARCH_AZURE_CONFIG)`). The Azure library reads no environment variable of its own,
 * so there are no aliases. The Entra ID fields come from `@leyyo/cloud-azure` (`_TENANT_ID`,
 * `_CLIENT_ID`, `_CLIENT_SECRET`, `_CLIENT_CERTIFICATE_PATH`, `_CLIENT_CERTIFICATE_PASSWORD`,
 * `_FEDERATED_TOKEN_FILE`, `_MANAGED_IDENTITY_CLIENT_ID`, `_AUTHORITY_HOST`); the admin key wins
 * when set, and the two never go together.
 */
@Config(SEARCH_AZURE_CONFIG, { prefix: 'SEARCH_AZURE', onDemand: true })
export class SearchAzureConfig
  extends azureCredentials.fieldsOf(Object)
  implements SearchAzureConf
{
  /** `SEARCH_AZURE_ENDPOINT`: the endpoint of the search service. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  endpoint!: string;
  /** `SEARCH_AZURE_API_KEY`: an admin key of the service; the Entra ID options without it. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  apiKey: string | undefined;
  /** `SEARCH_AZURE_TIMEOUT_MS`: how long a call may take; 5 minutes when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /**
   * `SEARCH_AZURE_EAGER`: the engine opens at start; off when missing (it opens on its first call).
   * `SEARCH_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
  /** `SEARCH_AZURE_INSECURE_REASON`: the exception from the transport policy, with its reason. */
  @Field(TransportInsecureConfig)
  @Sealed()
  insecure!: TransportInsecureConfig;
}
