import { describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { manticoreLoader } from '../src/library.ts';

describe('the entries of the package', () => {
  test('[search-t405] the main entry loads no Manticore client; the /sdk entry gives it', async () => {
    const load = vi.spyOn(manticoreLoader, 'load');
    await import('@leyyo/search-manticore');
    assert.equal(load.mock.calls.length, 0);
    const sdk = await import('@leyyo/search-manticore/sdk');
    assert.equal(load.mock.calls.length, 1);
    assert.equal(typeof sdk.manticoresearch.ApiClient, 'function');
  });
});
