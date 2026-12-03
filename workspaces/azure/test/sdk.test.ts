import { describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';

/** Whether the library was loaded. */
const library = vi.hoisted(() => ({ isLoaded: false }));

// A stand-in of the library that tells when it is loaded; no server is needed.
vi.mock('@azure/search-documents', () => {
  library.isLoaded = true;
  return { SearchIndexClient: () => ({}) };
});

describe('the entries of the package', () => {
  test('[search-t402] the main entry loads no Azure client; the /sdk entry gives it', async () => {
    await import('@leyyo/search-azure');
    assert.equal(library.isLoaded, false);
    const sdk = await import('@leyyo/search-azure/sdk');
    assert.equal(library.isLoaded, true);
    assert.equal(typeof sdk.azure.SearchIndexClient, 'function');
  });
});
