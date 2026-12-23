import { createRequire } from 'node:module';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';

// The driver loads `manticoresearch` with `require` (a CommonJS package), which no module mock
// sees; Node's module cache, shared by every `require`, tells whether the library was loaded. It
// holds for the sources and for the built package alike.
const nodeRequire = createRequire(import.meta.url);
const libraryPath = nodeRequire.resolve('manticoresearch');

describe('the entries of the package', () => {
  test('[search-t405] the main entry loads no Manticore client; the /sdk entry gives it', async () => {
    assert.equal(libraryPath in nodeRequire.cache, false);
    await import('@leyyo/search-manticore');
    assert.equal(libraryPath in nodeRequire.cache, false);
    const sdk = await import('@leyyo/search-manticore/sdk');
    assert.equal(libraryPath in nodeRequire.cache, true);
    assert.equal(typeof sdk.manticoresearch.ApiClient, 'function');
  });
});
