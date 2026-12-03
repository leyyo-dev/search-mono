import { describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';

/** Whether the library was loaded. */
const library = vi.hoisted(() => ({ isLoaded: false }));

// A stand-in of the library that tells when it is loaded; no server is needed.
vi.mock('algoliasearch', () => {
  library.isLoaded = true;
  return { algoliasearch: () => ({}) };
});

describe('the entries of the package', () => {
  test('[search-t401] the main entry loads no Algolia client; the /sdk entry gives it', async () => {
    await import('@leyyo/search-algolia');
    assert.equal(library.isLoaded, false);
    const sdk = await import('@leyyo/search-algolia/sdk');
    assert.equal(library.isLoaded, true);
    assert.equal(typeof sdk.algolia.algoliasearch, 'function');
  });
});
