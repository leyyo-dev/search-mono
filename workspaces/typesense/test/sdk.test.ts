import { describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';

/** Whether the library was loaded. */
const library = vi.hoisted(() => ({ isLoaded: false }));

// A stand-in of the library that tells when it is loaded; no server is needed.
vi.mock('typesense', () => {
  library.isLoaded = true;
  return { Client: () => ({}) };
});

describe('the entries of the package', () => {
  test('[search-t410] the main entry loads no Typesense client; the /sdk entry gives it', async () => {
    await import('@leyyo/search-typesense');
    assert.equal(library.isLoaded, false);
    const sdk = await import('@leyyo/search-typesense/sdk');
    assert.equal(library.isLoaded, true);
    assert.equal(typeof sdk.typesense.Client, 'function');
  });
});
