import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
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
  test('[5.1.2] ping fails on a closed engine', async () => {
    const engine = FakeEngine.create('closed').configure({}).attach();
    await assert.rejects(engine.ping(), SearchUnavailableError);
  });

  test('[5.1.6] refused credentials or a timed-out call fail that call only; the connection stays up', async () => {
    config.load({ sources: [testTool.source()] });
    const cache = FakeEngine.create('cache').configure({}).optional().attach();
    const host = new SearchHost();
    await host.connect();
    cache.define('items', { fields: { title: 'text' } });
    cache.native.next = fakeLibraryError('auth', 'forbidden');
    const denied = await testTool.rejectionOf(cache.count('items'));
    assert.ok(denied instanceof SearchAuthenticationError);
    assert.ok(!(denied instanceof ServiceUnavailableError));
    cache.native.next = fakeLibraryError('timeout', 'took too long');
    const late = await testTool.rejectionOf(cache.count('items'));
    assert.ok(late instanceof SearchTimeoutError);
    assert.equal(late.params['$status'], 504);
    assert.equal(connections.find('search', 'cache')?.isUp, true);
    assert.equal(await cache.count('items'), 0);
    await host.close();
  });

  test('[5.1.7] the HTTP status of an engine gives the error class', () => {
    const engine = FakeEngine.create('statuses').configure({}).attach();
    const classOf = (status: number): unknown =>
      (engine as unknown as { classOfStatus: (status: number) => unknown }).classOfStatus(status);
    assert.equal(classOf(401), SearchAuthenticationError);
    assert.equal(classOf(403), SearchAuthenticationError);
    assert.equal(classOf(408), SearchTimeoutError);
    assert.equal(classOf(504), SearchTimeoutError);
    assert.equal(classOf(503), SearchUnavailableError);
    assert.equal(classOf(200), undefined);
  });
});
