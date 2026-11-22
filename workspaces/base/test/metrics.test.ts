import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, testResets } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { SearchMemory, searches } from '@leyyo/search';
import { FakeEngine, fakeLibraryError } from './fake.ts';

afterEach(async () => {
  searches.$testReset();
  config.$testReset();
  await testResets.$testRun();
});

describe('metrics', () => {
  test('[search-t168] operations are counted by how they ended and timed, per connection', async () => {
    config.load({ sources: [testTool.source()] });
    const infra = testTool.infra();
    const memory = SearchMemory.create('main').configure({}).attach();
    await memory.connect();
    await memory.ensureIndex('products', { fields: { name: 'text' } });
    await memory.upsert('products', [{ id: 'p1', name: 'Red shoe' }]);
    await memory.search('products', { query: 'secret words' });
    await memory.ping();
    const fake = FakeEngine.create('broken').configure({}).attach();
    await fake.connect();
    fake.define('items', { fields: {} });
    fake.native.next = fakeLibraryError('quota', 'too many');
    await assert.rejects(fake.count('items'));
    const operations = infra.metrics.get('search_operations_total')?.calls ?? [];
    const counted = (connection: string, op: string, result: string): number =>
      operations.filter(
        (c) =>
          c.labels['connection'] === connection &&
          c.labels['op'] === op &&
          c.labels['result'] === result,
      ).length;
    assert.equal(counted('main', 'ensure-index', 'ok'), 1);
    assert.equal(counted('main', 'upsert', 'ok'), 1);
    assert.equal(counted('main', 'search', 'ok'), 1);
    assert.equal(counted('main', 'ping', 'ok'), 1);
    assert.equal(counted('broken', 'count', 'error'), 1);
    const durations = infra.metrics.get('search_operation_duration_seconds')?.calls ?? [];
    assert.equal(
      durations.filter((c) => c.labels['connection'] === 'main' && c.labels['op'] === 'search')
        .length,
      1,
    );
    const labels = JSON.stringify([...operations, ...durations].map((c) => c.labels));
    assert.ok(!labels.includes('products'));
    assert.ok(!labels.includes('p1'));
    assert.ok(!labels.includes('secret'));
  });
});
