/**
 * The Azure AI Search SDK the engine uses, for applications that need it:
 * `import { azure } from '@leyyo/search-azure/sdk'`. Kept out of the main entry, so importing the
 * driver loads no SDK; the driver loads it when the engine opens.
 */
export * as azure from '@azure/search-documents';
