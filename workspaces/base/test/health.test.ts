import { afterEach, describe, expect, it } from 'vitest';
import { config } from '@leyyo/core';
import '@leyyo/app-infra';
import { health } from '@leyyo/app-infra';
import { SearchHost, SearchUnavailableError, searches, searchMetrics } from '@leyyo/search';
import { FakeEngine } from './fake.ts';

afterEach(() => {
  searches.$testReset();
  searchMetrics.$testReset();
  health.$testReset();
  config.$testReset();
});

describe('[5.1] health checks', () => {
  it('[5.1.1] every connection gets a non-critical check once @leyyo/app-infra is loaded', async () => {
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    const main = FakeEngine.create('main').configure({}).attach();
    const host = new SearchHost();
    await host.connect();
    expect((await health.check()).components['search-main']).toMatchObject({
      status: 'UP',
      critical: false,
    });
    expect(main.native.calls).toContain('check');
    await main.close();
    await host.close();
  });

  it('[5.1.2] ping fails on a closed engine', async () => {
    const engine = FakeEngine.create('closed').configure({}).attach();
    await expect(engine.ping()).rejects.toThrow(SearchUnavailableError);
  });
});
