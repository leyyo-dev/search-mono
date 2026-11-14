import { afterEach, describe, expect, it, vi } from 'vitest';
import { config, connections, ServiceUnavailableError } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import '@leyyo/app-infra';
import { health } from '@leyyo/app-infra';
import {
  SearchAuthenticationError,
  SearchHost,
  SearchTimeoutError,
  SearchUnavailableError,
  searches,
} from '@leyyo/search';
import { FakeEngine, fakeLibraryError } from './fake.ts';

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
  it('[5.1.2] ping fails on a closed engine', async () => {
    const engine = FakeEngine.create('closed').configure({}).attach();
    await expect(engine.ping()).rejects.toThrow(SearchUnavailableError);
  });

  it('[5.1.6] refused credentials or a timed-out call fail that call only; the connection stays up', async () => {
    config.load({ sources: [testTool.source()] });
    const cache = FakeEngine.create('cache').configure({}).optional().attach();
    const host = new SearchHost();
    await host.connect();
    cache.define('items', { fields: { title: 'text' } });
    cache.native.next = fakeLibraryError('auth', 'forbidden');
    const denied = await testTool.rejectionOf(cache.count('items'));
    expect(denied).toBeInstanceOf(SearchAuthenticationError);
    expect(denied).not.toBeInstanceOf(ServiceUnavailableError);
    cache.native.next = fakeLibraryError('timeout', 'took too long');
    const late = await testTool.rejectionOf(cache.count('items'));
    expect(late).toBeInstanceOf(SearchTimeoutError);
    expect((late as SearchTimeoutError).params['$status']).toBe(504);
    expect(connections.find('search', 'cache')?.isUp).toBe(true);
    expect(await cache.count('items')).toBe(0);
    await host.close();
  });

  it('[5.1.7] the HTTP status of an engine gives the error class', () => {
    const engine = FakeEngine.create('statuses').configure({}).attach();
    const classOf = (status: number): unknown =>
      (engine as unknown as { classOfStatus: (status: number) => unknown }).classOfStatus(status);
    expect(classOf(401)).toBe(SearchAuthenticationError);
    expect(classOf(403)).toBe(SearchAuthenticationError);
    expect(classOf(408)).toBe(SearchTimeoutError);
    expect(classOf(504)).toBe(SearchTimeoutError);
    expect(classOf(503)).toBe(SearchUnavailableError);
    expect(classOf(200)).toBeUndefined();
  });
});
