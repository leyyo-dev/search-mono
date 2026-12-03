import { describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';

/** Whether the library was loaded. */
const library = vi.hoisted(() => ({ isLoaded: false }));

// A stand-in of the library that tells when it is loaded; no server is needed.
vi.mock('@orama/orama', () => {
  library.isLoaded = true;
  return { create: () => ({}) };
});

describe('the entries of the package', () => {
  test('[search-t409] the main entry loads no Orama; the /sdk entry gives it', async () => {
    await import('@leyyo/search-orama');
    assert.equal(library.isLoaded, false);
    const sdk = await import('@leyyo/search-orama/sdk');
    assert.equal(library.isLoaded, true);
    assert.equal(typeof sdk.orama.create, 'function');
  });
});
