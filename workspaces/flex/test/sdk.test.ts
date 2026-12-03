import { describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';

/** Whether the library was loaded. */
const library = vi.hoisted(() => ({ isLoaded: false }));

// A stand-in of the library that tells when it is loaded; no server is needed.
vi.mock('flexsearch', () => {
  library.isLoaded = true;
  return { default: () => ({}) };
});

describe('the entries of the package', () => {
  test('[search-t403] the main entry loads no FlexSearch; the /sdk entry gives it', async () => {
    await import('@leyyo/search-flex');
    assert.equal(library.isLoaded, false);
    const sdk = await import('@leyyo/search-flex/sdk');
    assert.equal(library.isLoaded, true);
    assert.equal(typeof sdk.FlexSearch, 'function');
  });
});
