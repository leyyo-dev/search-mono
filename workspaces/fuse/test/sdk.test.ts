import { describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';

/** Whether the library was loaded. */
const library = vi.hoisted(() => ({ isLoaded: false }));

// A stand-in of the library that tells when it is loaded; no server is needed.
vi.mock('fuse.js', () => {
  library.isLoaded = true;
  return { default: () => ({}) };
});

describe('the entries of the package', () => {
  test('[search-t404] the main entry loads no Fuse.js; the /sdk entry gives it', async () => {
    await import('@leyyo/search-fuse');
    assert.equal(library.isLoaded, false);
    const sdk = await import('@leyyo/search-fuse/sdk');
    assert.equal(library.isLoaded, true);
    assert.equal(typeof sdk.Fuse, 'function');
  });
});
