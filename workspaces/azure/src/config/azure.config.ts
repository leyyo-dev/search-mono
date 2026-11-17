import type { SearchIndexClient } from '@azure/search-documents';
import { Config, Field, Sealed, Secret } from '@leyyo/core';
import type { SearchOptions } from '@leyyo/search';

/** A credential of the Azure SDK: a key credential or a token credential. */
export type SearchAzureCredential = ConstructorParameters<typeof SearchIndexClient>[1];

/** The FQN of `SearchAzureConfig`, its token in `.configure(...)`. */
export const SEARCH_AZURE_CONFIG = 'leyyo.search.azure.SearchAzureConfig';

/**
 * The options of an Azure AI Search engine as its config carries them: the service and its admin
 * key. A credential object comes only from code (`SearchAzureOptions`).
 */
export interface SearchAzureConf extends SearchOptions {
  /** The endpoint of the search service: `https://<service>.search.windows.net`. */
  readonly endpoint: string;
  /** An admin key of the service; give it or `credential`, not both. */
  readonly apiKey?: string | undefined;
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
 * so there are no aliases. A credential object cannot come from the environment: with the config,
 * the engine uses the admin key.
 */
@Config(SEARCH_AZURE_CONFIG, { prefix: 'SEARCH_AZURE', onDemand: true })
export class SearchAzureConfig implements SearchAzureConf {
  /** `SEARCH_AZURE_ENDPOINT`: the endpoint of the search service. */
  @Field('leyyo.core.PlainText') @Sealed() endpoint!: string;
  /** `SEARCH_AZURE_API_KEY`: an admin key of the service. */
  @Field('leyyo.core.PlainText') @Secret() @Sealed() apiKey!: string;
  /** `SEARCH_AZURE_TIMEOUT_MS`: how long a call may take; 5 minutes when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined') timeoutMs: number | undefined;
}
