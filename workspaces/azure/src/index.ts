import './guard.ts';

export {
  SEARCH_AZURE_CONFIG,
  SearchAzureConfig,
  type SearchAzureConf,
  type SearchAzureCredential,
  type SearchAzureOptions,
} from './config/azure.config.ts';
export { SearchAzure, SearchAzureSetup, type SearchAzureNative } from './azure.ts';
// The only Azure AI Search client of the process; applications import it from here.
export * as azure from '@azure/search-documents';
