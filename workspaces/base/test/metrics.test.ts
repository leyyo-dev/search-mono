import { afterEach, describe, expect, it } from 'vitest';
import { config } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { MetricsService } from '@leyyo/app-infra';
import { SearchMemory, searches, searchMetrics } from '@leyyo/search';
import { FakeEngine, fakeLibraryError } from './fake.ts';

afterEach(() => {
  searchMetrics.$testReset();
  searches.$testReset();
  config.$testReset();
});

describe('[7.1] metrics', () => {
  it('[7.1.1] operations are counted by how they ended and timed, per connection', async () => {
    config.load({ sources: [testTool.source()] });
    const service = new MetricsService();
    searchMetrics.attach(service);
    searchMetrics.attach(service);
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
    await expect(fake.count('items')).rejects.toThrow();
    const text = await service.render();
    expect(text).toContain(
      'search_operations_total{connection="main",op="ensure-index",result="ok"} 1',
    );
    expect(text).toContain('search_operations_total{connection="main",op="upsert",result="ok"} 1');
    expect(text).toContain('search_operations_total{connection="main",op="search",result="ok"} 1');
    expect(text).toContain('search_operations_total{connection="main",op="ping",result="ok"} 1');
    expect(text).toContain(
      'search_operations_total{connection="broken",op="count",result="error"} 1',
    );
    expect(text).toContain(
      'search_operation_duration_seconds_count{connection="main",op="search"} 1',
    );
    expect(text).not.toContain('products');
    expect(text).not.toContain('p1');
    expect(text).not.toContain('secret');
  });
});
