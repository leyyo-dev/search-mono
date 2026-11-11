import { afterEach, describe, expect, it, vi } from 'vitest';
import { config, connections, Injectable } from '@leyyo/core';
import '@leyyo/app-infra';
import { health } from '@leyyo/app-infra';
import {
  InjectSearch,
  SearchHost,
  SearchUnavailableError,
  searches,
  type SearchBase,
} from '@leyyo/search';
import { FakeEngine } from './fake.ts';

// The metrics are not reset here: infra's shared registry keeps their names, so attaching them
// again after a reset would be a duplicate.
afterEach(() => {
  vi.useRealTimers();
  connections.$testReset();
  searches.$testReset();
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

  it('[5.1.3] an optional connection that cannot open lets the start go on, fails fast and comes back', async () => {
    vi.useFakeTimers();
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    const cache = FakeEngine.create('cache').configure({}).optional().attach();
    cache.failOpen = new SearchUnavailableError({ engine: 'cache', op: 'connect' });
    const host = new SearchHost();
    await host.connect();
    expect((await health.check()).components['search-cache']).toMatchObject({
      status: 'DOWN',
      critical: false,
      required: false,
    });
    await expect(cache.hasIndex('items')).rejects.toBeInstanceOf(SearchUnavailableError);
    expect(cache.isConnected).toBe(false);
    cache.failOpen = undefined;
    await vi.advanceTimersByTimeAsync(1000);
    expect(connections.find('search', 'cache')?.isUp).toBe(true);
    expect(cache.isConnected).toBe(true);
    await host.close();
  });

  it('[5.1.4] a required connection that cannot open stops the start', async () => {
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    const main = FakeEngine.create('main').configure({}).attach();
    main.failOpen = new SearchUnavailableError({ engine: 'main', op: 'connect' });
    await expect(new SearchHost().connect()).rejects.toBeInstanceOf(SearchUnavailableError);
  });

  it('[5.1.5] the classes that inject a connection are its users', async () => {
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    FakeEngine.create('friends').configure({}).attach();
    @Injectable()
    class FriendSearch {
      @InjectSearch('friends') accessor engine!: SearchBase;
    }
    const host = new SearchHost();
    await host.connect();
    expect(new FriendSearch().engine.name).toBe('friends');
    expect((await health.check()).components['search-friends']).toMatchObject({
      required: true,
      usedBy: ['FriendSearch'],
    });
    await host.close();
  });
});
