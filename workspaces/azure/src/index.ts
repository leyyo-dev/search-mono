import './guard.ts';

export {
  AzureSearchEngine,
  AzureSearchSetup,
  type AzureSearchClientOptions,
  type AzureSearchCredential,
  type AzureSearchSetupOptions,
} from './azure.ts';
// The only Azure AI Search client of the process; applications import it from here.
export * as azure from '@azure/search-documents';
